import { randomUUID } from "node:crypto";
import pg from "pg";
import sharp from "sharp";
import { closePool, db } from "@/server/db";
import { ensureWorkspace, type Workspace } from "@/server/workspace";
import { setClock } from "@/server/clock";
import { migrate } from "../scripts/migrate";
import { resetEnvForTests } from "@/server/env";
import { resetDbEnvForTests } from "@/server/dbenv";
import { resetProviderForTests } from "@/server/payments";

export const admin = () => new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
export async function sql(text: string, params: unknown[] = []) {
  const c = admin();
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}

// Usuario de prueba directo en la tabla de Better Auth (las pruebas de dominio no pasan por HTTP).
export async function makeOwner(label = "dueno"): Promise<{ userId: string; ws: Workspace; email: string }> {
  const userId = randomUUID();
  const email = `${label}-${userId.slice(0, 8)}@ejemplo.test`;
  await db.q(`insert into "user"(id, name, email, "emailVerified") values ($1,$2,$3,true)`, [userId, label, email]);
  return { userId, ws: await ensureWorkspace(userId), email };
}

export const png = (w = 64, h = 64, rgb = { r: 200, g: 80, b: 40 }) =>
  sharp({ create: { width: w, height: h, channels: 3, background: rgb } }).png().toBuffer();
export const jpeg = (w = 64, h = 64) => sharp({ create: { width: w, height: h, channels: 3, background: "#336699" } }).jpeg().toBuffer();
export const webp = (w = 64, h = 64) => sharp({ create: { width: w, height: h, channels: 3, background: "#996633" } }).webp().toBuffer();
export const file = (buffer: Buffer, name: string, type: string) => ({ buffer, name, type });

export const resetClock = () => setClock(null);
export { closePool };

// Identidad de envío del revisor (un id por acción explícita; los reintentos lo reutilizan).
export const sid = () => randomUUID();

// ───────────── Utilidades para pruebas de concurrencia, entorno y migraciones ─────────────

// Espera DETERMINISTA: hasta que haya `n` sesiones de vb_app esperando un bloqueo cuya consulta cumpla `like`.
// Sin dormir "un rato": se consulta pg_stat_activity hasta observar el bloqueo real (con tiempo máximo).
export async function waitBlocked(n: number, like: string, timeoutMs = 10_000) {
  const t0 = Date.now();
  for (;;) {
    const rows = await sql("select pid from pg_stat_activity where usename = 'vb_app' and wait_event_type = 'Lock' and query ilike $1", [like]);
    if (rows.length >= n) return rows.length;
    if (Date.now() - t0 > timeoutMs) throw new Error(`No se observaron ${n} sesión(es) bloqueada(s) con ${like}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

// Crea (y migra) otra base en el MISMO clúster temporal. declare: entorno que se le declara (null = sin declarar).
export async function newDatabase(name: string, o: { upTo?: string; declare?: "production" | "development" | null } = {}) {
  const base = process.env.ADMIN_DATABASE_URL!.replace(/\/[^/]+$/, "");
  const c = new pg.Client({ connectionString: `${base}/postgres` });
  await c.connect();
  await c.query(`create database ${name}`);
  await c.end();
  const admin = `${base}/${name}`;
  const app = admin.replace("postgres:postgres@", "vb_app:vb_app_test@");
  await migrate(admin, { dev: o.declare !== "production", upTo: o.upTo });
  if (o.declare === "production" || (o.declare === "development" && o.upTo)) {
    const a = new pg.Client({ connectionString: admin });
    await a.connect();
    await a.query("insert into app_environment(kind) values ($1)", [o.declare]);
    await a.end();
  }
  return { admin, app, name };
}
export const q = async (url: string, text: string, params: unknown[] = []) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
};

export const PROD_ENV: Record<string, string | undefined> = {
  APP_ENV: "production", APP_URL: "https://vistobueno.test", BETTER_AUTH_SECRET: "x".repeat(40),
  STORAGE_DRIVER: "supabase", SUPABASE_URL: "https://s.test", SUPABASE_SERVICE_ROLE_KEY: "no-es-real",
  PAYMENTS_PROVIDER: undefined, MP_MODE: "live", MP_ACCESS_TOKEN: "t", MP_WEBHOOK_SECRET: "w", MP_COLLECTOR_ID: "2000002",
  BUSINESS_LEGAL_NAME: "Empresa de Prueba SA", BUSINESS_CONTACT_EMAIL: "contacto@ejemplo.test", BUSINESS_ADDRESS: "Calle 1",
};
// Cambia las variables de entorno y reinicia las cachés que dependen de ellas; devuelve cómo restaurarlas.
export async function useEnv(o: Record<string, string | undefined>) {
  const saved = { ...process.env };
  for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await closePool();
  resetEnvForTests(); resetProviderForTests(); resetDbEnvForTests();
  return async () => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    await closePool();
    resetEnvForTests(); resetProviderForTests(); resetDbEnvForTests();
  };
}
