// Política de las migraciones (pura y probada en tests/migrate-policy.test.ts). Decide, ANTES de conectar:
//  · el entorno (APP_ENV explícito; solo se admite su ausencia para el destino local por defecto),
//  · si el destino es local o remoto (análisis estructurado de la URL, no coincidencia de texto),
//  · qué se puede hacer con el rol de aplicación `vb_app`: una contraseña FIJA solo existe en desarrollo local explícito;
//    en una base remota solo se fija la contraseña fuerte que el operador entrega por variable de entorno, una vez.
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { isLoopbackUrl } from "../src/server/db-ssl";

export const LOCAL_DEFAULT_URL = "postgres://postgres:postgres@localhost:54329/vistobueno";

export type Plan =
  | { ok: true; env: "development" | "production"; target: "local" | "remote"; url: string; fixedAppPassword: boolean; appPassword?: string; rotate: boolean }
  | { ok: false; error: string };

export function planMigration(e: Record<string, string | undefined>): Plan {
  const appEnv = e.APP_ENV;
  if (appEnv !== undefined && appEnv !== "development" && appEnv !== "production") return { ok: false, error: `APP_ENV debe ser development o production (recibido: ${appEnv.slice(0, 20)}).` };
  const explicit = e.MIGRATE_DATABASE_URL;
  if (!explicit) {
    if (appEnv === "production") return { ok: false, error: "En producción define MIGRATE_DATABASE_URL (rol propietario del esquema, no vb_app)." };
    // Sin URL: el destino es el clúster local por defecto (inequívocamente local); APP_ENV ausente equivale a development local.
    return { ok: true, env: "development", target: "local", url: LOCAL_DEFAULT_URL, fixedAppPassword: true, rotate: false };
  }
  let u: URL;
  try { u = new URL(explicit); } catch { return { ok: false, error: "MIGRATE_DATABASE_URL no es una URL de PostgreSQL válida." }; }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") return { ok: false, error: "MIGRATE_DATABASE_URL debe empezar por postgres:// o postgresql://." };
  const target = isLoopbackUrl(explicit) ? "local" : "remote";
  if (!appEnv) return { ok: false, error: target === "remote" ? "Destino remoto: define APP_ENV=development o APP_ENV=production de forma explícita (una variable ausente no autoriza nada sobre una base remota)." : "Define APP_ENV de forma explícita cuando se indica MIGRATE_DATABASE_URL." };
  if (appEnv === "production" && target === "local") return { ok: false, error: "APP_ENV=production no es compatible con un destino local." };
  if (target === "remote" && decodeURIComponent(u.username).toLowerCase().startsWith("vb_app")) return { ok: false, error: "Las migraciones usan el rol propietario del esquema, nunca vb_app." };
  const strong = e.VB_APP_DB_PASSWORD;
  if (target === "remote" && strong !== undefined && strong.length < 24) return { ok: false, error: "VB_APP_DB_PASSWORD debe tener al menos 24 caracteres." };
  return { ok: true, env: appEnv, target, url: explicit, fixedAppPassword: appEnv === "development" && target === "local", appPassword: target === "remote" ? strong : undefined, rotate: e.VB_APP_ROTATE === "1" };
}

// Verificador SCRAM-SHA-256 de PostgreSQL: se envía ya derivado, así el texto plano nunca viaja en una sentencia ni queda en los registros.
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}
export function verifierMatches(verifier: string, password: string): boolean {
  const m = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)$/.exec(verifier);
  if (!m) return false;
  const again = scramVerifier(password, Buffer.from(m[2], "base64"), Number(m[1]));
  const a = Buffer.from(again), b = Buffer.from(verifier);
  return a.length === b.length && timingSafeEqual(a, b);
}

type Q = { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> };
// Configura el rol de aplicación según el plan. Devuelve qué hizo (sin valores secretos).
export async function applyAppRole(c: Q, plan: Extract<Plan, { ok: true }>, role = "vb_app"): Promise<"fixed-dev-password" | "password-set" | "password-preserved" | "no-password-given"> {
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error("nombre de rol no válido");
  if (plan.fixedAppPassword) {
    await c.query(`alter role ${role} login password 'vb_app_dev'`); // solo desarrollo LOCAL explícito
    return "fixed-dev-password";
  }
  if (plan.target === "local") return "no-password-given"; // producción local no existe (rechazado arriba); defensivo
  const r = await c.query("select rolcanlogin from pg_roles where rolname = $1", [role]);
  if (!r.rowCount) throw new Error(`El rol ${role} no existe: aplica las migraciones primero.`);
  const canLogin = r.rows[0].rolcanlogin === true;
  if (canLogin && !plan.rotate) return "password-preserved"; // ya tiene contraseña: no se toca en ejecuciones posteriores
  if (!plan.appPassword) return "no-password-given";
  await c.query(`alter role ${role} login password '${scramVerifier(plan.appPassword)}'`);
  return "password-set";
}
