import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";

export type Database = pg.Pool;
export type Tx = pg.PoolClient;
export const json = (value: unknown) => JSON.stringify(value);

export function createDb(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error("Set DATABASE_URL before starting the platform.");
  return new pg.Pool({ connectionString, max: 12 });
}

export async function transaction<T>(db: Database, work: (client: Tx) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(db: Database) {
  const directory = resolve("server/migrations");
  const files = (await readdir(directory)).filter((file) => /^\d+_\w+\.sql$/.test(file)).sort();
  await transaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(4216072)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)");
    const done = new Set((await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(({ name }) => name));
    for (const file of files) {
      if (done.has(file)) continue;
      await client.query(await readFile(resolve(directory, file), "utf8"));
      await client.query("INSERT INTO schema_migrations VALUES ($1)", [file]);
    }
  });
}

export async function audit(db: Database | Tx, actor: string | null, entity: string, action: string, data: unknown = {}) {
  await db.query("INSERT INTO audit(actor_id,entity_id,action,data) VALUES ($1,$2,$3,$4)", [actor, entity, action, json(data)]);
}
