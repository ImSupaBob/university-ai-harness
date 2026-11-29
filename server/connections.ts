import { z } from "zod";
import { invalid } from "./http-errors.js";

const spec = z.object({
  kind: z.enum(["model", "mcp"]),
  url: z.url(),
  tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
});
type Connection = z.infer<typeof spec>;

export class Connections {
  private readonly entries;

  constructor(raw = process.env.CONNECTIONS_JSON ?? "{}") {
    this.entries = z.record(z.string().regex(/^[\w.-]{1,100}$/), spec).parse(JSON.parse(raw));
    for (const entry of Object.values(this.entries)) {
      const url = new URL(entry.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
        throw new Error("Approved connections require an HTTP(S) endpoint without embedded credentials, query or fragment.");
      }
    }
  }

  list() {
    return Object.entries(this.entries).map(([id, { kind, url }]) => ({ id, kind, origin: new URL(url).origin }));
  }

  get(id: string, kind: Connection["kind"]) {
    const entry = Object.hasOwn(this.entries, id) ? this.entries[id] : undefined;
    if (!entry || entry.kind !== kind) throw invalid("Choose an approved connection.");
    const token = entry.tokenEnv ? process.env[entry.tokenEnv] : undefined;
    if (entry.tokenEnv && !token) throw invalid("The connection's server-side secret is unavailable.");
    return { url: entry.url, token };
  }
}
