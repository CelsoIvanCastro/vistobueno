import path from "node:path";
import { startPg } from "./pg";

let stop: () => Promise<void>;

export async function setup() {
  const db = await startPg();
  stop = db.stop;
  process.env.APP_ENV = "development";
  process.env.DATABASE_URL = db.app;
  process.env.ADMIN_DATABASE_URL = db.admin;
  process.env.STORAGE_DIR = path.join(db.dir, "storage");
  process.env.MAIL_OUTBOX_DIR = path.join(db.dir, "outbox");
  process.env.PAYMENTS_PROVIDER = "dev";
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-1234";
}

export async function teardown() { await stop?.(); }
