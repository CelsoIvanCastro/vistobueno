// Postgres REAL y temporal (no un doble): puerto aleatorio, datos en un directorio temporal, migraciones aplicadas.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { migrate } from "../scripts/migrate";

// embedded-postgres registra al importarse un hook de salida (async-exit-hook) que, en 'beforeExit', llama a
// process.exit(0): pisaba process.exitCode, que es donde Vitest marca sus fallos (pruebas rojas y también «error during
// close» de un globalTeardown). Resultado: suites rojas o con cierre roto salían con 0. Sus hooks se DEJAN intactos (limpian
// PostgreSQL ante Ctrl-C o una salida inesperada); solo se evita que un process.exit(0) pise un exitCode ya distinto de cero.
// (Idempotente: se aplica una vez por proceso.)
const unmaskExitCode = () => {
  const p = process as typeof process & { __vbExitCodeKept?: boolean };
  if (p.__vbExitCodeKept) return;
  p.__vbExitCodeKept = true;
  const exit = process.exit.bind(process);
  process.exit = ((code?: number) => exit(code === 0 && process.exitCode ? Number(process.exitCode) : code)) as typeof process.exit;
};
unmaskExitCode(); // el hook se registra al IMPORTAR embedded-postgres (aunque no se llegue a arrancar un clúster)

export async function startPg(o: { upTo?: string } = {}) {
  const port = 55000 + Math.floor(Math.random() * 3000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vb-pg-"));
  const server = new EmbeddedPostgres({ databaseDir: path.join(dir, "pg"), user: "postgres", password: "postgres", port, persistent: false, onLog: () => {}, onError: () => {} });
  await server.initialise();
  await server.start();
  await server.createDatabase("vb_test");
  const admin = `postgres://postgres:postgres@localhost:${port}/vb_test`;
  await migrate(admin, { dev: true, upTo: o.upTo });
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query("alter role vb_app login password 'vb_app_test'");
  await c.end();
  return {
    dir, admin,
    app: `postgres://vb_app:vb_app_test@localhost:${port}/vb_test`,
    stop: async () => { await server.stop(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
