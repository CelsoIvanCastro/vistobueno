// Arranca Postgres real + la app compilada (next start) en modo desarrollo (3100) y una segunda instancia en modo
// producción local (3101, apuntando a la MISMA base de desarrollo: debe cerrar en falso). Además un proveedor de correo
// FALSO (puerto 3198) que deja los mensajes en la bandeja de pruebas y responde 503 cuando el archivo E2E_MAIL_MODE dice "503".
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { startPg } from "../pg";

const procs: ChildProcess[] = [];
let stopDb: () => Promise<void>;
let fake: http.Server;

async function waitFor(url: string) {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(url, { redirect: "manual" })).status < 500) return; } catch { /* aún no */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`El servidor no respondió: ${url}`);
}

function start(port: number, env: Record<string, string>) {
  const p = spawn("npx", ["next", "start", "-p", String(port)], { env: { ...process.env, ...env, PORT: String(port) }, stdio: "ignore" });
  procs.push(p);
  return waitFor(`http://localhost:${port}/ayuda`);
}

export async function setup() {
  const db = await startPg();
  stopDb = db.stop;
  const outbox = path.join(db.dir, "outbox");
  const mode = path.join(db.dir, "mail-mode");
  fs.mkdirSync(outbox, { recursive: true });
  // Proveedor de correo falso: modo "503" → rechaza; si no, "acepta" (200) y deja el mensaje en la bandeja de pruebas.
  fake = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (fs.existsSync(mode) && fs.readFileSync(mode, "utf8").trim() === "503") { res.statusCode = 503; res.end("{}"); return; }
      const m = JSON.parse(body) as { to: string[]; subject: string; text: string };
      fs.writeFileSync(path.join(outbox, `${Date.now()}-${randomUUID().slice(0, 8)}.json`), JSON.stringify({ to: m.to[0], subject: m.subject, text: m.text, at: new Date().toISOString() }));
      res.statusCode = 200; res.end("{}");
    });
  });
  await new Promise<void>((r) => fake.listen(3198, "127.0.0.1", r));
  process.env.E2E_ADMIN_DB = db.admin;
  process.env.E2E_OUTBOX = outbox;
  process.env.E2E_MAIL_MODE = mode;
  process.env.E2E_BASE = "http://localhost:3100";
  process.env.E2E_PROD_BASE = "http://localhost:3101";
  process.env.E2E_CRON = "cron-secret-for-tests-1234";
  process.env.E2E_WEBHOOK_SECRET = "dev-webhook-secret-local-only";
  await Promise.all([
    start(3100, {
      APP_ENV: "development", APP_URL: "http://localhost:3100", DATABASE_URL: db.app, STORAGE_DIR: path.join(db.dir, "storage"),
      MAIL_OUTBOX_DIR: outbox, BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234", PAYMENTS_PROVIDER: "dev", CRON_SECRET: "cron-secret-for-tests-1234",
      RESEND_API_KEY: "clave-de-prueba-no-real", MAIL_FROM: "VistoBueno <avisos@ejemplo.test>", MAIL_API_URL: "http://127.0.0.1:3198/emails",
    }),
    // Producción local sobre una base DECLARADA 'development': toda operación con datos debe fallar cerrada.
    start(3101, {
      APP_ENV: "production", APP_URL: "https://vistobueno.test", DATABASE_URL: db.app,
      BETTER_AUTH_SECRET: "prod-like-secret-prod-like-secret-prod-like-1234", STORAGE_DRIVER: "supabase",
      SUPABASE_URL: "https://ejemplo.supabase.test", SUPABASE_SERVICE_ROLE_KEY: "no-es-una-clave-real",
    }),
  ]);
}

export async function teardown() {
  for (const p of procs) p.kill("SIGTERM");
  await new Promise<void>((r) => fake?.close(() => r()));
  await stopDb?.();
}
