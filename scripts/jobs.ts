// Tareas de mantenimiento reproducibles. Uso: npm run jobs -- <uploads|reconcile|notices|purge|housekeeping>
// Necesita DATABASE_URL (rol vb_app) y la configuración de almacenamiento/correo del entorno.
try { process.loadEnvFile(".env"); } catch {}
import { JOBS } from "../src/server/jobs";
import { closePool } from "../src/server/db";

const name = process.argv[2];
if (!name || !Object.hasOwn(JOBS, name)) {
  console.error(`Uso: npm run jobs -- <${Object.keys(JOBS).join("|")}>`);
  process.exit(1);
}
console.log(JSON.stringify(await JOBS[name](), null, 2));
await closePool();
