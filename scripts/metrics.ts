// Métricas agregadas del propio servicio (sin datos personales ni textos). Cifras separadas a propósito:
// cobrado bruto, devuelto y contracargos NO se combinan en un "ingreso neto" ni en ganancia.
// Uso: npm run ops:metrics   (necesita DATABASE_URL con permiso de lectura)
try { process.loadEnvFile(".env"); } catch {}
import { closePool, db } from "../src/server/db";

const one = async (sql: string) => (await db.one<Record<string, number>>(sql))!;
const funnel = await db.q<{ name: string; espacios: number }>(
  "select name, count(distinct workspace_id)::int espacios from analytics_events where name <> 'active_day' group by name order by name",
);
const repeat = await one("select count(*)::int espacios_con_2_o_mas_dias_de_uso from (select workspace_id from analytics_events where name = 'active_day' group by workspace_id having count(*) >= 2) x");
const pays = await db.q<{ status: string; environment: string; ordenes: number; importe_mxn: string }>(
  "select status, environment, count(*)::int ordenes, (sum(amount_cents)/100.0)::text importe_mxn from orders group by status, environment order by environment, status",
);
const review = await db.q("select kind, count(*)::int n from security_events where at > now() - interval '7 days' group by kind order by n desc limit 15");
console.log("Embudo (espacios distintos por evento):"); console.table(funnel);
console.log("Repetición de uso:", repeat);
console.log("Órdenes por estado y entorno (importes SEPARADOS; no es ingreso neto):"); console.table(pays);
console.log("Eventos de seguridad, últimos 7 días:"); console.table(review);
await closePool();
