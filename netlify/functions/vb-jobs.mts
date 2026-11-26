// Planificador de VistoBueno en Netlify: cada 10 minutos llama a las rutas /api/jobs/<tarea> de la propia app con CRON_SECRET.
// Solo corre en el despliegue PUBLICADO de producción (no en previews). La lógica de qué toca está en src/lib/job-schedule.ts.
import { jobsDue } from "../../src/lib/job-schedule";

export const config = { schedule: "*/10 * * * *" };

const run = async () => {
  const base = process.env.APP_URL?.replace(/\/$/, "");
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) { console.error("vb-jobs: faltan APP_URL o CRON_SECRET; no se ejecutó nada"); return; }
  const due = jobsDue(new Date());
  const results = await Promise.allSettled(due.map(async (job) => {
    const r = await fetch(`${base}/api/jobs/${job}`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(20_000) });
    const text = (await r.text()).slice(0, 300); // el cuerpo trae solo contadores; nunca secretos
    console.log(`vb-jobs ${job} -> ${r.status} ${text}`);
    if (!r.ok) throw new Error(`${job}: HTTP ${r.status}`);
  }));
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length) console.error(`vb-jobs: ${failed.length}/${due.length} tarea(s) fallaron`);
};

export default run;
