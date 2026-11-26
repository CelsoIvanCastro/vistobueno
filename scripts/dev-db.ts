// PostgreSQL real y local para desarrollo. Datos en .data.nosync (iCloud ignora las carpetas *.nosync:
// un Postgres no debe vivir en una carpeta sincronizada). (binarios oficiales vía embedded-postgres).
// Solo para desarrollo/pruebas: no es el backend de producción.
import fs from "node:fs";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";

const dir = path.resolve(".data.nosync/pg");
const port = Number(process.env.DEV_DB_PORT ?? 54329);
const first = !fs.existsSync(path.join(dir, "PG_VERSION"));

const pg = new EmbeddedPostgres({
  databaseDir: dir,
  user: "postgres",
  password: "postgres",
  port,
  persistent: true,
  onLog: () => {},
  onError: (e) => console.error(e),
});

if (first) await pg.initialise();
await pg.start();
if (first) await pg.createDatabase("vistobueno");
console.log(`PostgreSQL de desarrollo listo en localhost:${port} (base "vistobueno"). Ctrl+C para detener.`);

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
