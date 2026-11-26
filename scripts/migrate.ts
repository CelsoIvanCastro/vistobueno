// Aplica db/migrations/*.sql en orden (cada archivo en una transacción). Con APP_ENV=development
// aplica también db/dev/*.sql (tablas del simulador de pagos). Nunca borra datos.
// En una base NUEVA de desarrollo declara su entorno (development). El entorno de producción NO se declara aquí:
// se hace con `npm run db:declare-env -- production --confirm` (ver docs/ENTREGA.md).
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { pgConfig } from "../src/server/db-ssl";
import { applyAppRole, planMigration } from "./migrate-policy";

try { process.loadEnvFile(".env"); } catch {}

export async function migrate(connectionString: string, opts: { dev: boolean; upTo?: string }) {
  const client = new pg.Client(pgConfig(connectionString, process.env.DATABASE_SSL_CA));
  await client.connect();
  try {
    await client.query(
      "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const dirs = ["db/migrations", ...(opts.dev ? ["db/dev"] : [])];
    const applied: string[] = [];
    for (const dir of dirs) {
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
        if (opts.upTo && dir === "db/migrations" && f.slice(0, 4) > opts.upTo) continue; // tests de actualización
        const name = `${dir}/${f}`;
        const done = await client.query("select 1 from schema_migrations where name = $1", [name]);
        if (done.rowCount) continue;
        await client.query("begin");
        try {
          await client.query(fs.readFileSync(path.resolve(name), "utf8"));
          await client.query("insert into schema_migrations(name) values ($1)", [name]);
          await client.query("commit");
          applied.push(name);
        } catch (e) {
          await client.query("rollback");
          throw new Error(`Falló ${name}: ${(e as Error).message}`);
        }
      }
    }
    if (opts.dev && !opts.upTo) await declareIfFresh(client, "development");
    return applied;
  } finally {
    await client.end();
  }
}

// Una base solo se declara automáticamente si está VACÍA (sin usuarios, espacios ni órdenes) y no tiene ya entorno.
async function declareIfFresh(client: pg.Client, kind: "development") {
  const has = await client.query("select to_regclass('public.app_environment') t");
  if (!has.rows[0].t) return;
  const cur = await client.query("select kind from app_environment");
  if (cur.rowCount) return;
  const n = await client.query(`select (select count(*) from "user") + (select count(*) from workspaces) + (select count(*) from orders) as n`);
  if (Number(n.rows[0].n) === 0) await client.query("insert into app_environment(kind) values ($1)", [kind]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const plan = planMigration(process.env);
  if (!plan.ok) {
    console.error(plan.error);
    process.exit(1);
  }
  // Se informa el destino sin credenciales: entorno, tipo (local/remoto) y servidor.
  const host = new URL(plan.url).hostname;
  console.log(`Migrando: entorno ${plan.env}, destino ${plan.target} (${host}).`);
  const applied = await migrate(plan.url, { dev: plan.env === "development" });
  console.log(applied.length ? `Migraciones aplicadas:\n${applied.join("\n")}` : "Sin migraciones pendientes.");
  const c = new pg.Client(pgConfig(plan.url, process.env.DATABASE_SSL_CA));
  await c.connect();
  const env = (await c.query("select kind from app_environment")).rows[0]?.kind;
  const role = await applyAppRole(c, plan);
  await c.end();
  console.log({ "fixed-dev-password": "Rol vb_app: contraseña local de desarrollo.", "password-set": "Rol vb_app: contraseña fuerte establecida (no se vuelve a tocar).", "password-preserved": "Rol vb_app: contraseña existente conservada.", "no-password-given": "Rol vb_app: sin cambios (no se entregó VB_APP_DB_PASSWORD)." }[role]);
  if (!env) {
    console.warn(
      "\n⚠ Esta base NO tiene entorno declarado: la aplicación se negará a usarla.\n" +
        "  Declara el entorno una sola vez: npm run db:declare-env -- <development|production> --confirm",
    );
  } else console.log(`Entorno declarado de la base: ${env}`);
}
