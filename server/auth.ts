import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { FastifyReply, FastifyRequest } from "fastify";
import { campusRole, credentials, email, id, password, type Account } from "../shared/contracts.js";
import { z } from "zod";
import { audit, transaction, type Database, type Tx } from "./db.js";
import { HttpError, invalid, missing } from "./http-errors.js";

const derive = promisify(scrypt) as (plain: string, salt: Buffer, size: number, options: object) => Promise<Buffer>;
const scryptOptions = { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const cookie = "agent_session";
const sessionSeconds = 8 * 60 * 60;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const fallbackSalt = randomBytes(16);
const fallbackKey = randomBytes(64);

async function hashPassword(plain: string) {
  const salt = randomBytes(16);
  const key = await derive(plain, salt, 64, scryptOptions);
  return salt.toString("hex") + ":" + key.toString("hex");
}

async function verifyPassword(plain: string, hash: string | null) {
  const [salt, key] = hash?.split(":").map((value) => Buffer.from(value, "hex")) ?? [fallbackSalt, fallbackKey];
  const matched = timingSafeEqual(await derive(plain, salt, 64, scryptOptions), key);
  return hash !== null && matched;
}

async function issueLink(client: Tx, account: string, origin: string) {
  const secret = token();
  await client.query("DELETE FROM account_tokens WHERE account_id = $1", [account]);
  await client.query("INSERT INTO account_tokens VALUES($1,$2,now()+interval '24 hours')", [digest(secret), account]);
  return new URL("/activate#token=" + secret, origin).href;
}

export async function bootstrap(db: Database, address: string, origin: string) {
  return transaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(4216073)");
    const normalized = email.parse(address);
    const { rows: [existing] } = await client.query<{ id: string; email: string; password_hash: string | null }>(
      "SELECT id,email,password_hash FROM accounts WHERE role='admin' LIMIT 1 FOR UPDATE",
    );
    if (existing) {
      if (existing.email !== normalized || existing.password_hash) throw new Error("The initial administrator has already been created.");
      return issueLink(client, existing.id, origin);
    }
    const { rows: [account] } = await client.query("INSERT INTO accounts(email,role) VALUES ($1,'admin') RETURNING id", [normalized]);
    await audit(client, null, account.id, "admin.initialized");
    return issueLink(client, account.id, origin);
  });
}

export class Auth {
  private attempts = new Map<string, { count: number; until: number }>();
  private hashing = 0;

  constructor(private db: Database, private origin: string) {}

  private rateLimit(bucket: string, limit: number) {
    const now = Date.now();
    if (this.attempts.size > 1000) {
      for (const [key, entry] of this.attempts) if (entry.until < now) this.attempts.delete(key);
    }
    const entry = this.attempts.get(bucket);
    if (!entry || entry.until < now) this.attempts.set(bucket, { count: 1, until: now + 300_000 });
    else if (++entry.count > limit) throw new HttpError(429, "rate_limited", "Try again in a few minutes.");
  }

  private async passwordWork<T>(work: () => Promise<T>) {
    if (this.hashing >= 3) throw new HttpError(429, "rate_limited", "Try again in a moment.");
    this.hashing++;
    try {
      return await work();
    } finally {
      this.hashing--;
    }
  }

  async current(request: FastifyRequest) {
    const secret = request.cookies[cookie];
    if (!secret) return null;
    const { rows: [account] } = await this.db.query<Account>(
      "SELECT a.id,a.email,a.role,a.active FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.digest=$1 AND s.expires_at>now() AND a.active",
      [digest(secret)],
    );
    return account ?? null;
  }

  async require(request: FastifyRequest, admin = false) {
    const user = await this.current(request);
    if (!user) throw new HttpError(401, "sign_in_required", "Sign in to continue.");
    if (admin && user.role !== "admin") throw new HttpError(403, "forbidden", "Administrator access is required.");
    return user;
  }

  async login(request: FastifyRequest, reply: FastifyReply) {
    const input = credentials.parse(request.body);
    this.rateLimit("login:" + request.ip, 100);
    this.rateLimit("login:" + request.ip + "/" + input.email, 12);
    const { rows: [account] } = await this.db.query<Account & { password_hash: string | null }>(
      "SELECT id,email,role,active,password_hash FROM accounts WHERE email=$1", [input.email],
    );
    const matched = await this.passwordWork(() => verifyPassword(input.password, account?.password_hash ?? null));
    if (!matched || !account.active) throw new HttpError(401, "wrong_credentials", "The email or password is incorrect.");
    const loginRole = account.role === "user" ? "student" : account.role;
    if (input.role && input.role !== loginRole) throw new HttpError(401, "wrong_role", "Choose the login role assigned to your account.");
    const secret = token();
    await transaction(this.db, async (client) => {
      const { rowCount } = await client.query("SELECT 1 FROM accounts WHERE id=$1 AND active AND password_hash=$2 AND role=$3 FOR UPDATE", [account.id, account.password_hash, account.role]);
      if (!rowCount) throw new HttpError(401, "wrong_credentials", "The email or password is incorrect.");
      await client.query("DELETE FROM sessions WHERE account_id=$1 AND expires_at<=now()", [account.id]);
      await client.query("INSERT INTO sessions VALUES($1,$2,now()+$3*interval '1 second')", [digest(secret), account.id, sessionSeconds]);
    });
    reply.setCookie(cookie, secret, { httpOnly: true, sameSite: "strict", secure: this.origin.startsWith("https:"), path: "/", maxAge: sessionSeconds });
    const { id, email, role, active } = account;
    return { id, email, role, active };
  }

  async logout(request: FastifyRequest, reply: FastifyReply) {
    const secret = request.cookies[cookie];
    if (secret) await this.db.query("DELETE FROM sessions WHERE digest=$1", [digest(secret)]);
    reply.clearCookie(cookie, { path: "/" });
    return { ok: true };
  }

  async activate(request: FastifyRequest) {
    this.rateLimit("activation:" + request.ip, 60);
    const input = z.object({ token: z.string().regex(/^[\w-]{43}$/), password }).parse(request.body);
    const key = digest(input.token);
    const { rows: [link] } = await this.db.query<{ account_id: string }>(
      "SELECT account_id FROM account_tokens WHERE digest=$1 AND expires_at>now()", [key],
    );
    if (!link) throw invalid("This link is invalid or expired.");
    const hash = await this.passwordWork(() => hashPassword(input.password));
    await transaction(this.db, async (client) => {
      const valid = await client.query("SELECT 1 FROM accounts WHERE id=$1 AND active FOR UPDATE", [link.account_id]);
      if (!valid.rowCount) throw invalid("This link is invalid or expired.");
      const used = await client.query("DELETE FROM account_tokens WHERE digest=$1 AND expires_at>now()", [key]);
      if (!used.rowCount) throw invalid("This link is invalid or expired.");
      await client.query("UPDATE accounts SET password_hash=$2 WHERE id=$1", [link.account_id, hash]);
      await client.query("DELETE FROM sessions WHERE account_id=$1", [link.account_id]);
      await audit(client, link.account_id, link.account_id, "account.password_set");
    });
    return { ok: true };
  }

  async list() {
    const { rows } = await this.db.query<Account>("SELECT id,email,role,active,password_hash IS NULL AS invited FROM accounts ORDER BY email");
    return rows;
  }

  async invite(user: Account, body: unknown) {
    const input = z.object({ email, role: campusRole.default("student") }).parse(body);
    return transaction(this.db, async (client) => {
      const { rows: [account] } = await client.query<Account>(
        "INSERT INTO accounts(email,role) VALUES($1,$2) ON CONFLICT(email) DO NOTHING RETURNING id,email,role,active",
        [input.email, input.role],
      );
      if (!account) throw new HttpError(409, "account_exists", "An account already uses this email.");
      await audit(client, user.id, account.id, "account.invited");
      return { account, link: await issueLink(client, account.id, this.origin) };
    });
  }

  async reset(user: Account, account: string) {
    return transaction(this.db, async (client) => {
      const found = await client.query("SELECT 1 FROM accounts WHERE id=$1 AND active FOR UPDATE", [id.parse(account)]);
      if (!found.rowCount) throw missing("Active account not found.");
      await audit(client, user.id, account, "account.reset_link");
      return { link: await issueLink(client, account, this.origin) };
    });
  }

  async setActive(user: Account, account: string, body: unknown) {
    const { active } = z.object({ active: z.boolean() }).parse(body);
    if (account === user.id) throw invalid("You cannot block your own administrator account.");
    await transaction(this.db, async (client) => {
      const result = await client.query("UPDATE accounts SET active=$2 WHERE id=$1 AND role<>'admin'", [id.parse(account), active]);
      if (!result.rowCount) throw missing("User account not found.");
      if (!active) {
        await client.query("DELETE FROM sessions WHERE account_id=$1", [account]);
        await client.query("DELETE FROM account_tokens WHERE account_id=$1", [account]);
      }
      await audit(client, user.id, account, active ? "account.enabled" : "account.disabled");
    });
    return { ok: true };
  }
}
