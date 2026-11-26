// Declara UNA VEZ el entorno de una base (development | production). Nunca sobrescribe una declaración existente.
// Para producción comprueba que la base no contiene datos de prueba ni de procedencia desconocida: no promueve
// datos automáticamente. Recomendado: una base de producción NUEVA y vacía.
// Uso: npm run db:declare-env -- production --confirm [--existing-data-reviewed]
try { process.loadEnvFile(".env"); } catch {}
import pg from "pg";
import { pgConfig } from "../src/server/db-ssl";

const [kind, ...flags] = process.argv.slice(2);
if ((kind !== "development" && kind !== "production") || !flags.includes("--confirm")) {
  console.error("Uso: npm run db:declare-env -- <development|production> --confirm [--existing-data-reviewed]");
  process.exit(1);
}
const url = process.env.MIGRATE_DATABASE_URL ?? (kind === "development" ? "postgres://postgres:postgres@localhost:54329/vistobueno" : undefined);
if (!url) { console.error("Define MIGRATE_DATABASE_URL (rol propietario del esquema)."); process.exit(1); }

const c = new pg.Client(pgConfig(url, process.env.DATABASE_SSL_CA));
await c.connect();
try {
  if (!(await c.query("select to_regclass('public.app_environment') t")).rows[0].t) throw new Error("Aplica primero las migraciones (npm run db:migrate).");
  const cur = (await c.query("select kind from app_environment")).rows[0]?.kind;
  if (cur) {
    if (cur === kind) { console.log(`Sin cambios: la base ya está declarada como ${cur}.`); process.exit(0); }
    throw new Error(`La base ya está declarada como ${cur}; no se sobrescribe. Usa una base distinta para ${kind}.`);
  }
  if (kind === "production") {
    const problems: string[] = [];
    const q = async (s: string) => Number((await c.query(s)).rows[0].n);
    if ((await c.query("select to_regclass('public.dev_provider_payments') t")).rows[0].t) problems.push("existe la tabla del simulador de pagos (dev_provider_payments)");
    const bad = await q("select count(*) n from orders where not (provider = 'mercadopago' and environment = 'live')");
    if (bad) problems.push(`${bad} orden(es) de prueba o de procedencia desconocida`);
    const testPays = await q("select count(*) n from payments where not live_mode or provider <> 'mercadopago'");
    if (testPays) problems.push(`${testPays} pago(s) de prueba o de procedencia desconocida`);
    const users = await q(`select count(*) n from "user"`);
    if (users && !flags.includes("--existing-data-reviewed")) problems.push(`${users} usuario(s) ya existen (si son legítimos, repite con --existing-data-reviewed tras revisarlos)`);
    if (problems.length) {
      console.error("No se declara producción en esta base:\n - " + problems.join("\n - ") + "\nNo se borran ni se promueven datos automáticamente. Usa una base nueva.");
      process.exit(2);
    }
  }
  await c.query("insert into app_environment(kind) values ($1)", [kind]);
  console.log(`Base declarada como ${kind}. Es definitivo (no se puede cambiar desde la aplicación).`);
} finally {
  await c.end();
}
