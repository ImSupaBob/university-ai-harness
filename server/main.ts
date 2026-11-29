import { createApp } from "./app.js";
import { createDb } from "./db.js";

const db = createDb();
try {
  const trustedProxies = process.env.TRUST_PROXY?.split(",").map((entry) => entry.trim()).filter(Boolean);
  const app = await createApp({ db, origin: process.env.APP_ORIGIN ?? "http://localhost:3000", logger: true, trustedProxies });
  const stop = async () => {
    await app.close();
    await db.end();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 3000) });
  } catch (error) {
    await app.close();
    throw error;
  }
} catch (error) {
  await db.end();
  throw error;
}
