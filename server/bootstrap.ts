import { bootstrap } from "./auth.js";
import { createDb, migrate } from "./db.js";

const address = process.argv[2];
if (!address) throw new Error("Usage: npm run admin:init -- admin@example.edu");
const db = createDb();
try {
  await migrate(db);
  console.log(await bootstrap(db, address, process.env.APP_ORIGIN ?? "http://localhost:3000"));
} finally {
  await db.end();
}
