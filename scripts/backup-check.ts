// Comprueba EN DESARROLLO que una copia física del clúster se restaura con datos, RLS y privilegios intactos.
// No toca el Postgres de desarrollo ni producción: crea dos clústeres temporales.
// Producción: ver docs/ENTREGA.md (pg_dump/pg_restore o los respaldos del proveedor; no se afirma ninguno sin comprobarlo).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { migrate } from "./migrate";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vb-backup-"));
const mk = (dir: string, port: number) =>
  new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "postgres", port, persistent: true, onLog: (m) => process.env.DEBUG_PG && console.log(String(m).trim()), onError: (m) => process.env.DEBUG_PG && console.error(String(m).trim()) });
const query = async (port: number, sql: string) => {
  const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/vb` });
  await c.connect();
  try { return (await c.query(sql)).rows; } finally { await c.end(); }
};
const snapshot = (port: number) => query(port, `select
  (select count(*) from "user") users, (select count(*) from workspaces) workspaces, (select count(*) from projects) projects,
  (select count(*) from pieces) pieces, (select count(*) from plan_limits) plans,
  (select count(*) from pg_tables where schemaname = 'public' and not rowsecurity) tables_without_rls,
  has_table_privilege('anon', 'public.projects', 'select') anon_reads,
  (select md5(string_agg(id::text || name, ',' order by id)) from projects) projects_digest`).then((r) => r[0]);

try {
  const a = mk(path.join(tmp, "a"), 55901);
  await a.initialise(); await a.start(); await a.createDatabase("vb");
  await migrate("postgres://postgres:postgres@localhost:55901/vb", { dev: true });
  await query(55901, `insert into "user"(id, name, email, "emailVerified") values ('u1','n','respaldo@ejemplo.test',true)`);
  await query(55901, `insert into workspaces(owner_user_id) select 'u1'`);
  await query(55901, `insert into access_periods(workspace_id, kind, starts_at, ends_at) select id, 'trial', now(), now() + interval '7 days' from workspaces`);
  await query(55901, `insert into projects(workspace_id, name) select id, 'Proyecto de respaldo' from workspaces`);
  const before = await snapshot(55901);
  await a.stop(); // parada limpia: la copia en frío es consistente

  fs.cpSync(path.join(tmp, "a"), path.join(tmp, "b"), { recursive: true });
  fs.chmodSync(path.join(tmp, "b"), 0o700); // Postgres exige 0700 en el directorio de datos; la copia no lo conserva sola
  const b = mk(path.join(tmp, "b"), 55902);
  await b.start();
  const after = await snapshot(55902);
  await b.stop();

  const same = JSON.stringify(before) === JSON.stringify(after);
  console.log("Antes   :", before);
  console.log("Restaurado:", after);
  if (!same || Number(after.tables_without_rls) !== 0 || after.anon_reads !== false || Number(after.projects) !== 1) throw new Error("La restauración NO coincide");
  console.log("OK: la copia física se restauró con los mismos datos, RLS activo y sin acceso de anon.");
} catch (e) { console.error("FALLÓ:", e ?? "(error sin detalle)"); process.exitCode = 1; } finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
