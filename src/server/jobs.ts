import { OPS, PLAN, addDays } from "@/lib/limits";
import { now } from "./clock";
import { db } from "./db";
import { env } from "./env";
import { abandonStaleReservations, deletionQueueStats, processDeletions, retryFailedDeletions } from "./files";
import { mailQueueStats, processMailQueue } from "./mail";
import { runReconcile } from "./reconcile";
import { purgeWorkspace, runNotices } from "./retention";
import { logSecurity } from "./security";

// Tareas reproducibles (CLI: npm run jobs -- <nombre>; HTTP: /api/jobs/<nombre> con CRON_SECRET en Authorization: Bearer).
// Ninguna está programada automáticamente: ver docs/ENTREGA.md. Cada ejecución está acotada y devuelve su estado operativo.
export const JOBS: Record<string, () => Promise<unknown>> = {
  // Reservas de subida abandonadas → baja con tarea de borrado; luego se procesa la cola (reintentos acotados).
  async uploads() {
    const abandoned = await abandonStaleReservations();
    const deletions = await processDeletions();
    return { abandoned, deletions, queue: await deletionQueueStats() };
  },
  // Operación: devuelve a la cola las eliminaciones que agotaron sus reintentos (tras corregir la causa).
  async "storage-retry"() {
    return { requeued: await retryFailedDeletions() };
  },
  // Pagos: ver server/reconcile.ts (cupos por grupo, backoff, arrendamiento, cierre de órdenes).
  async reconcile() {
    return runReconcile();
  },
  // Aviso previo de purga por CICLO de vencimiento; solo cuenta que el proveedor de correo lo acepte.
  async notices() {
    const r = await runNotices();
    return { ...r, note: r.failed || r.permanentlyFailed ? "Avisos sin aceptar por el proveedor: no se purgarán esos espacios (correo no configurado o con error)." : undefined };
  },
  // Purga: solo con PURGE_ENABLED=true; revalida acceso, gracia y aviso del ciclo vigente bajo el bloqueo del espacio.
  async purge() {
    if (env().PURGE_ENABLED !== "true") return { skipped: "PURGE_ENABLED no es true; no se borró nada." };
    // Espacios vencidos, con contenido y con la gracia cumplida. El LÍMITE se aplica solo a los ELEGIBLES (aviso aceptado
    // del ciclo vigente con los días de aviso cumplidos), del más antiguo al más nuevo: antes se limitaba ANTES de mirar
    // el aviso y 200 espacios con aviso fallido bloqueaban a todos los siguientes. purgeWorkspace revalida bajo bloqueo.
    const n = now();
    const END = "(select max(ends_at) from valid_access_periods a where a.workspace_id = w.id)";
    const expired = `from workspaces w
        where exists (select 1 from projects p where p.workspace_id = w.id)
          and exists (select 1 from valid_access_periods a where a.workspace_id = w.id)
          and not exists (select 1 from valid_access_periods a where a.workspace_id = w.id and a.ends_at > $1)
          and ${END} + interval '${PLAN.graceDays} days' < $1`;
    const cyc = `from retention_cycles c where c.workspace_id = w.id and c.access_end is not distinct from ${END}`;
    const eligible = `exists (select 1 ${cyc} and c.state = 'sent' and c.notice_sent_at + interval '${OPS.purgeNoticeDays} days' <= $1)`;
    const cands = await db.q<{ id: string }>(`select w.id ${expired} and ${eligible} order by ${END}, w.id limit 200`, [n]);
    let purged = 0;
    const skipped: Record<string, number> = {};
    for (const c of cands) {
      const r = await purgeWorkspace(c.id);
      if (r.purged) purged++; else skipped[r.reason ?? "unknown"] = (skipped[r.reason ?? "unknown"] ?? 0) + 1;
    }
    // Los que NO son elegibles se informan por motivo (misma nomenclatura que purgeWorkspace) sin recorrerlos uno a uno.
    const why = await db.q<{ reason: string; n: number }>(
      `select case when not exists (select 1 ${cyc}) then 'no_notice_cycle'
                   when exists (select 1 ${cyc} and c.state = 'failed') then 'notice_failed'
                   when exists (select 1 ${cyc} and c.state = 'sent') then 'notice_too_recent'
                   else 'notice_not_sent' end reason, count(*)::int n
         ${expired} and not ${eligible} group by 1`,
      [n],
    );
    for (const w of why) skipped[w.reason] = (skipped[w.reason] ?? 0) + w.n;
    if (Object.keys(skipped).length) await logSecurity("purge_skipped", { detail: skipped });
    return { candidates: cands.length, purged, skipped };
  },
  // Correo transaccional (verificación y recuperación): worker de la cola durable.
  async mail() {
    return { ...(await processMailQueue()), queue: await mailQueueStats() };
  },
  // Retención de registros técnicos: 90 días de eventos de seguridad; ventanas de límites, sesiones y colas terminadas.
  async housekeeping() {
    const a = await db.q("delete from security_events where at < $1 returning id", [addDays(now(), -OPS.securityLogDays)]);
    const b = await db.q("delete from rate_limits where window_start < $1 returning key", [addDays(now(), -1)]);
    const c = await db.q("delete from review_sessions where expires_at < $1 returning id", [now()]);
    const d = await db.q("delete from login_throttle where updated_at < $1 returning key", [addDays(now(), -1)]);
    const e = await db.q("delete from outbound_mail where state in ('sent', 'stored', 'expired', 'failed') and updated_at < $1 returning id", [addDays(now(), -14)]);
    await db.q("delete from deleted_user_ids where deleted_at < $1", [addDays(now(), -7)]); // la marca solo cubre encolados tardíos (segundos)
    const f = await db.q("delete from retention_cycles where state in ('obsolete', 'purged') and updated_at < $1 returning id", [addDays(now(), -OPS.securityLogDays)]);
    return { security_events: a.length, rate_limits: b.length, review_sessions: c.length, login_throttle: d.length, outbound_mail: e.length, retention_cycles: f.length };
  },
};
