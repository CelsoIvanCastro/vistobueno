import { OPS } from "@/lib/limits";
import { now } from "./clock";
import { db, tx } from "./db";
import { reconcileOrder } from "./billing";
import { logSecurity } from "./security";

// COLA DE CONCILIACIÓN (persistente). Dos grupos con cupo propio por ejecución:
//  · "unresolved": órdenes pending (aún pueden recibir un pago o uno pudo perder su webhook) → 70 % del presupuesto;
//  · "watch": órdenes approved dentro de la vigilancia de devoluciones/contracargos (OPS.refundWatchDays) → 30 %.
// Si un grupo no usa su cupo, el sobrante se ofrece al otro. Orden estable por (reconcile_next_at, id): cada orden
// atendida pasa al final (su próxima consulta se aplaza), así las nuevas no desplazan a las antiguas y todas se atienden
// en ⌈vencidas / cupo⌉ ejecuciones. Arrendamiento por orden (varios workers no duplican; un worker muerto no bloquea para
// siempre: el lease vence). Un fallo individual aplaza SOLO esa orden con espera creciente; tras varios fallos seguidos del
// proveedor se corta la ejecución. La aplicación de resultados es idempotente (applyPayment).

type Group = "unresolved" | "watch";
type Claimed = { id: string; workspace_id: string; status: string; created_at: Date; closes_at: Date; reconcile_attempts: number; group: Group };

async function claim(group: Group, n: number): Promise<Claimed[]> {
  if (n <= 0) return [];
  const lease = new Date(now().getTime() + OPS.reconcileLeaseMinutes * 60_000);
  const params: unknown[] = [lease, n];
  let cond = "status = 'pending'";
  if (group === "watch") { cond = `status = 'approved' and created_at > vb_now() - interval '${OPS.refundWatchDays} days'`; }
  const rows = await db.q<Omit<Claimed, "group">>(
    `update orders set reconcile_lease_until = $1
      where id in (select id from orders
                    where ${cond} and workspace_id is not null and reconcile_next_at <= vb_now()
                      and (reconcile_lease_until is null or reconcile_lease_until < vb_now())
                    order by reconcile_next_at asc, id asc limit $2 for update skip locked)
      returning id, workspace_id, status, created_at, closes_at, reconcile_attempts`,
    params,
  );
  return rows.map((r) => ({ ...r, group }));
}

const errClass = (e: unknown) => String((e as Error)?.message ?? e).replace(/[^\w .:-]/g, "").slice(0, 80) || "error";

// Cierra una orden sin pago aprobado tras su ventana de pago + vigilancia tardía. Revalida bajo bloqueo.
export async function expireOrderIfStale(orderId: string): Promise<boolean> {
  return tx(async (t) => {
    const o = await t.one<{ status: string; stale: boolean; paid: boolean }>(
      `select status, (closes_at + interval '${OPS.lateWatchDays} days' < $2) stale,
              exists (select 1 from payments p where p.order_id = orders.id and p.status in ('approved', 'refunded', 'charged_back')) paid
         from orders where id = $1 for update`,
      [orderId, now()],
    );
    if (!o || o.status !== "pending" || !o.stale || o.paid) return false;
    await t.q("update orders set status = 'expired', updated_at = $2 where id = $1", [orderId, now()]);
    return true;
  });
}

export type ReconcileReport = {
  budget: number; claimed: number; reviewed: number; resolved: number; expired: number; failed: number; deferred: number;
  queue: { unresolvedDue: number; watchDue: number; oldestDueMinutes: number | null };
};

export async function runReconcile(o: { budget?: number } = {}): Promise<ReconcileReport> {
  const budget = o.budget ?? OPS.reconcileBudget;
  const capU = Math.ceil(budget * 0.7);
  const capW = budget - capU;
  const u = await claim("unresolved", capU);
  const w = await claim("watch", capW);
  const leftover = budget - u.length - w.length;
  let extra: Claimed[] = [];
  if (leftover > 0) {
    if (u.length === capU) extra = await claim("unresolved", leftover);
    else if (w.length === capW) extra = await claim("watch", leftover);
  }
  // Primero lo sin resolver, luego la vigilancia.
  const queue = [...u, ...extra.filter((x) => x.group === "unresolved"), ...w, ...extra.filter((x) => x.group === "watch")];
  const r: ReconcileReport = { budget, claimed: queue.length, reviewed: 0, resolved: 0, expired: 0, failed: 0, deferred: 0, queue: { unresolvedDue: 0, watchDue: 0, oldestDueMinutes: null } };
  let consecutive = 0;
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i];
    if (consecutive >= OPS.reconcileMaxConsecutiveFailures) {
      // Proveedor caído: no se insiste. El resto se devuelve a la cola sin penalizarlo.
      const rest = queue.slice(i).map((x) => x.id);
      await db.q("update orders set reconcile_lease_until = null where id = any($1::uuid[])", [rest]);
      r.deferred += rest.length;
      break;
    }
    // Un lote de hasta `budget` órdenes puede tardar más que un lease: antes de cada orden se renueva el de las que
    // faltan (solo si siguen siendo nuestras: un lease ya vencido no se pisa). Así otro worker no las reclama a mitad.
    await db.q(
      "update orders set reconcile_lease_until = $1 where id = any($2::uuid[]) and reconcile_lease_until >= vb_now()",
      [new Date(now().getTime() + OPS.reconcileLeaseMinutes * 60_000), queue.slice(i).map((x) => x.id)],
    );
    try {
      await reconcileOrder(c.workspace_id, c.id);
      const after = await db.one<{ status: string }>("select status from orders where id = $1", [c.id]);
      if (c.group === "unresolved" && after?.status !== "pending") r.resolved++;
      if (after?.status === "pending" && (await expireOrderIfStale(c.id))) r.expired++;
      const ageH = (now().getTime() - c.created_at.getTime()) / 3_600_000;
      const nextMin = c.group === "watch" ? 24 * 60 : ageH < 1 ? 15 : ageH < 24 ? 60 : 360;
      await db.q(
        "update orders set reconcile_next_at = $2, reconcile_attempts = 0, reconcile_lease_until = null, reconcile_last_at = $3, reconcile_last_error = null where id = $1",
        [c.id, new Date(now().getTime() + nextMin * 60_000), now()],
      );
      r.reviewed++;
      consecutive = 0;
    } catch (e) {
      r.failed++;
      consecutive++;
      const attempts = c.reconcile_attempts + 1;
      const waitMin = Math.min(12 * 60, 15 * 2 ** Math.min(attempts, 6));
      await db.q(
        "update orders set reconcile_attempts = $2, reconcile_last_error = $3, reconcile_next_at = $4, reconcile_lease_until = null where id = $1",
        [c.id, attempts, errClass(e), new Date(now().getTime() + waitMin * 60_000)],
      );
    }
  }
  const st = await db.one<{ u: number; w: number; oldest: number | null }>(
    `select count(*) filter (where status = 'pending' and reconcile_next_at <= vb_now())::int u,
            count(*) filter (where status = 'approved' and created_at > vb_now() - interval '${OPS.refundWatchDays} days' and reconcile_next_at <= vb_now())::int w,
            (extract(epoch from (vb_now() - min(reconcile_next_at) filter (where status in ('pending', 'approved') and reconcile_next_at <= vb_now()))) / 60)::int oldest
       from orders where workspace_id is not null`,
  );
  r.queue = { unresolvedDue: st?.u ?? 0, watchDue: st?.w ?? 0, oldestDueMinutes: st?.oldest ?? null };
  await logSecurity("reconcile_run", { detail: { reviewed: r.reviewed, resolved: r.resolved, failed: r.failed, deferred: r.deferred, expired: r.expired } });
  return r;
}
