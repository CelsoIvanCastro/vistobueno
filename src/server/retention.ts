import { randomUUID } from "node:crypto";
import { OPS, PLAN } from "@/lib/limits";
import { now } from "./clock";
import { db, tx, type Q } from "./db";
import { env } from "./env";
import { processDeletions, setDeleteReason } from "./files";
import { lockWorkspace } from "./locks";
import { sendMail } from "./mail";
import { logSecurity } from "./security";

// CICLO DE RETENCIÓN. Un aviso solo vale para el vencimiento concreto (access_end = fin del acceso efectivo,
// calculado con los periodos que realmente conceden acceso) al que se envió. Si el derecho de acceso cambia (renovación,
// devolución), los ciclos anteriores quedan "obsolete" y hace falta un aviso NUEVO antes de poder purgar.
// Evidencia de envío aceptada: SOLO que el proveedor de correo aceptó el mensaje (2xx). Una cola, un intento fallido o
// la bandeja de desarrollo no cuentan. Aceptación no es lectura ni entrega.

const END = "(select max(ends_at) from valid_access_periods where workspace_id = $1)";

// Lo llama quien concede o revoca beneficios, bajo el bloqueo del espacio, en la misma transacción.
export async function syncCycles(t: Q, wsId: string) {
  await t.q(
    `update retention_cycles set state = 'obsolete', claim_token = null, claim_until = null, updated_at = now()
      where workspace_id = $1 and state not in ('obsolete', 'purged') and access_end is distinct from ${END}`,
    [wsId],
  );
}

export type NoticeReport = { registered: number; sent: number; failed: number; obsolete: number; lost: number; pendingRetry: number; permanentlyFailed: number };

export async function runNotices(): Promise<NoticeReport> {
  const n = now();
  const lead = PLAN.graceDays - OPS.purgeNoticeDays;
  // 1) registrar el ciclo del vencimiento actual de cada espacio vencido con contenido
  const reg = await db.q(
    `insert into retention_cycles(workspace_id, access_end, grace_end, next_attempt_at)
     select w.id, a.m, a.m + interval '${PLAN.graceDays} days', $1 from workspaces w
       join lateral (select max(ends_at) m from valid_access_periods where workspace_id = w.id) a on true
      where a.m is not null and a.m + interval '${lead} days' <= $1
        and not exists (select 1 from valid_access_periods p where p.workspace_id = w.id and p.ends_at > $1)
        and exists (select 1 from projects pr where pr.workspace_id = w.id)
     on conflict (workspace_id, access_end) do update
        -- El mismo vencimiento vuelve a ser el vigente (renovación + devolución): su ciclo había quedado obsoleto y la
        -- unicidad impedía un aviso nuevo. Se REINICIA: toda evidencia anterior se borra y empieza un plazo nuevo.
        -- Un envío que siguiera en vuelo con el token anterior ya no puede cerrarlo (finalizeNotice exige el token).
        set state = 'pending', attempts = 0, notice_sent_at = null, notice_evidence = null, claim_token = null, claim_until = null,
            last_error = null, next_attempt_at = $1, updated_at = now()
      where retention_cycles.state = 'obsolete'
     returning id`,
    [n],
  );
  // 2) reclamar ciclos pendientes (arrendamiento: si el worker muere, se recupera al vencer claim_until)
  const token = randomUUID();
  const claimed = await db.q<{ id: string; workspace_id: string; attempts: number }>(
    `update retention_cycles set state = 'sending', claim_token = $1, claim_until = $2, attempts = attempts + 1, updated_at = now()
      where id in (select id from retention_cycles
                    where (state in ('pending', 'failed') and next_attempt_at <= vb_now() and attempts < $3) or (state = 'sending' and claim_until < vb_now())
                    order by next_attempt_at, id limit 50 for update skip locked)
      returning id, workspace_id, attempts`,
    [token, new Date(n.getTime() + OPS.reconcileLeaseMinutes * 60_000), OPS.noticeMaxAttempts],
  );
  const report: NoticeReport = { registered: reg.length, sent: 0, failed: 0, obsolete: 0, lost: 0, pendingRetry: 0, permanentlyFailed: 0 };
  for (const c of claimed) {
    const owner = await db.one<{ email: string; end: Date }>(
      `select u.email, (select max(ends_at) from valid_access_periods where workspace_id = w.id) as end
         from workspaces w join "user" u on u.id = w.owner_user_id where w.id = $1`,
      [c.workspace_id],
    );
    // Envío FUERA de toda transacción (llamada lenta a un proveedor).
    const res = owner
      ? await sendMail({
          to: owner.email,
          subject: "Tu contenido en VistoBueno se eliminará pronto",
          text: `Tu acceso venció. Puedes exportar tu información o renovar antes de que termine el periodo de conservación. Después, el contenido de trabajo puede eliminarse. Entra a tu cuenta para ver las fechas exactas.`,
        })
      : { status: "failed" as const, reason: "owner_missing" };
    const outcome = await finalizeNotice(c.id, token, res.status === "sent", res.status === "sent" ? null : (res as { reason?: string }).reason ?? res.status, c.attempts);
    report[outcome]++;
  }
  report.pendingRetry = Number((await db.one<{ n: number }>("select count(*)::int n from retention_cycles where state in ('pending','failed') and attempts < $1", [OPS.noticeMaxAttempts]))?.n ?? 0);
  report.permanentlyFailed = Number((await db.one<{ n: number }>("select count(*)::int n from retention_cycles where state = 'failed' and attempts >= $1", [OPS.noticeMaxAttempts]))?.n ?? 0);
  if (report.failed || report.permanentlyFailed) await logSecurity("retention_notice_run", { detail: { failed: report.failed, permanently_failed: report.permanentlyFailed } });
  return report;
}

// Cierra el envío bajo el bloqueo del espacio: si mientras tanto el ciclo dejó de ser el vigente (renovación), NO se marca.
async function finalizeNotice(cycleId: string, token: string, accepted: boolean, reason: string | null, attempts: number): Promise<"sent" | "failed" | "obsolete" | "lost"> {
  return tx(async (t) => {
    const ws = await t.one<{ workspace_id: string }>("select workspace_id from retention_cycles where id = $1", [cycleId]);
    if (!ws) return "lost";
    await lockWorkspace(t, ws.workspace_id, "update");
    const c = await t.one<{ current: boolean; active: boolean }>(
      `select c.access_end is not distinct from (select max(ends_at) from valid_access_periods where workspace_id = c.workspace_id) as current,
              exists (select 1 from valid_access_periods p where p.workspace_id = c.workspace_id and p.ends_at > $3) as active
         from retention_cycles c where c.id = $1 and c.claim_token = $2 and c.state = 'sending' for update`,
      [cycleId, token, now()],
    );
    if (!c) return "lost"; // otro worker o una renovación ya lo cambió
    if (!c.current || c.active) {
      await t.q("update retention_cycles set state = 'obsolete', claim_token = null, claim_until = null, updated_at = now() where id = $1", [cycleId]);
      return "obsolete";
    }
    if (accepted) {
      await t.q(
        "update retention_cycles set state = 'sent', notice_sent_at = $2, notice_evidence = 'provider_accepted', claim_token = null, claim_until = null, last_error = null, updated_at = now() where id = $1",
        [cycleId, now()],
      );
      return "sent";
    }
    const waitMin = Math.min(24 * 60, 60 * 2 ** Math.min(attempts, 5));
    await t.q(
      "update retention_cycles set state = 'failed', claim_token = null, claim_until = null, last_error = $2, next_attempt_at = $3, updated_at = now() where id = $1",
      [cycleId, (reason ?? "unknown").slice(0, 60), new Date(now().getTime() + waitMin * 60_000)],
    );
    return "failed";
  });
}

export type PurgeResult = { purged: boolean; reason?: string };

// Punto transaccional de la purga: bajo el MISMO bloqueo del espacio que toma el cobro, se revalida acceso efectivo,
// fin de la gracia y un aviso válido PARA ESTE CICLO. Si la renovación se confirmó antes, la purga se cancela. Si la
// purga se confirmó antes, el contenido ya no se puede restaurar (y el pago posterior igualmente concede acceso nuevo).
export async function purgeWorkspace(id: string): Promise<PurgeResult> {
  if (env().PURGE_ENABLED !== "true") return { purged: false, reason: "purge_disabled" };
  const result = await tx(async (t): Promise<PurgeResult> => {
    await lockWorkspace(t, id, "update");
    const n = now();
    const r = await t.one<{ access_end: Date | null; active: boolean; has_content: boolean; grace_ok: boolean }>(
      `select (select max(ends_at) from valid_access_periods where workspace_id = $1) as access_end,
              exists (select 1 from valid_access_periods where workspace_id = $1 and ends_at > $2) as active,
              exists (select 1 from projects where workspace_id = $1) as has_content,
              coalesce((select max(ends_at) + interval '${PLAN.graceDays} days' < $2 from valid_access_periods where workspace_id = $1), false) as grace_ok`,
      [id, n],
    );
    if (!r?.access_end) return { purged: false, reason: "no_access_history" };
    if (r.active) return { purged: false, reason: "access_active" };
    if (!r.has_content) return { purged: false, reason: "nothing_to_purge" };
    if (!r.grace_ok) return { purged: false, reason: "grace_not_met" };
    const cyc = await t.one<{ id: string; state: string; recent: boolean }>(
      `select c.id, c.state, (c.notice_sent_at + interval '${OPS.purgeNoticeDays} days' > $2) as recent
         from retention_cycles c where c.workspace_id = $1 and c.access_end is not distinct from (select max(ends_at) from valid_access_periods where workspace_id = $1) for update`,
      [id, n],
    );
    if (!cyc) return { purged: false, reason: "no_notice_cycle" };
    if (cyc.state !== "sent") return { purged: false, reason: cyc.state === "failed" ? "notice_failed" : "notice_not_sent" };
    if (cyc.recent) return { purged: false, reason: "notice_too_recent" };
    await t.q("update retention_cycles set state = 'purged', updated_at = now() where id = $1", [cyc.id]);
    await setDeleteReason(t, "purge");
    await t.q("delete from projects where workspace_id = $1", [id]); // cascada: piezas, versiones, comentarios, decisiones, enlaces
    await t.q("delete from storage_objects where workspace_id = $1", [id]); // cada baja deja su tarea de borrado
    return { purged: true };
  });
  if (result.purged) {
    await processDeletions({ wsId: id });
    await logSecurity("workspace_purged", { detail: { workspace: id } });
  }
  return result;
}
