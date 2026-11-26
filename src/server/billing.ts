import { WebhookSignatureValidator } from "mercadopago";
import { OPS, PLAN, addDays } from "@/lib/limits";
import { now } from "./clock";
import { DomainError, notFound } from "./errors";
import { db, tx, type Q } from "./db";
import { env } from "./env";
import { paymentsEnabled } from "./business";
import { expectedCollector, provider, RANK, webhookSecret, type PayStatus, type ProviderPayment } from "./payments";
import { logSecurity, rateLimit } from "./security";
import { syncCycles } from "./retention";
import { cleanText } from "./validate";
import { track, type Workspace } from "./workspace";
import { isUuid } from "./validate";

// La orden y el precio nacen en el servidor, a partir de PLAN. El navegador no envía importe, moneda ni días.
export async function createOrder(ws: Workspace, userId: string): Promise<{ orderId: string; url: string }> {
  if (!paymentsEnabled()) throw new DomainError("payments_disabled", 503);
  const e = env();
  const n = now();
  const closes = addDays(n, OPS.paymentWindowDays);
  // Procedencia de la orden (proveedor + modo) fijada por el servidor; es inmutable (trigger) y SQL solo reconoce
  // beneficios de órdenes válidas para el entorno declarado de la base.
  const o = await db.one<{ id: string }>(
    `insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, provider, closes_at, reconcile_next_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [ws.id, userId, PLAN.priceCents, PLAN.currency, PLAN.accessDays, e.orderEnvironment, e.paymentsProvider, closes, new Date(n.getTime() + 5 * 60_000)],
  );
  const orderId = o!.id;
  try {
    const c = await provider().createCheckout({
      orderId, amountCents: PLAN.priceCents, currency: PLAN.currency,
      title: `VistoBueno · acceso por ${PLAN.accessDays} días (pago único)`,
      notificationUrl: `${e.APP_URL}/api/webhooks/mercadopago`,
      backUrl: `${e.APP_URL}/app/cuenta?orden=${orderId}`,
      expiresAt: closes,
    });
    await db.q("update orders set preference_id = $2, init_point = $3, updated_at = $4 where id = $1", [orderId, c.preferenceId, c.initPoint, now()]);
    return { orderId, url: c.initPoint };
  } catch {
    // Nunca llegó a existir una página de pago para esta orden: se cancela (no admite intentos).
    await db.q("update orders set status = 'cancelled', updated_at = $2 where id = $1 and status = 'pending'", [orderId, now()]);
    await logSecurity("checkout_failed", { userId });
    throw new DomainError("checkout_unavailable", 502);
  }
}

// ───────────── Webhook ─────────────
export function verifyWebhookSignature(h: { xSignature: string | null; xRequestId: string | null; dataId: string | null }): boolean {
  const secret = webhookSecret();
  if (!secret) return false;
  try {
    // Sin tolerancia de reloj: MP reintenta con la misma firma durante días y la idempotencia cubre los repetidos.
    WebhookSignatureValidator.validate({ xSignature: h.xSignature, xRequestId: h.xRequestId, dataId: h.dataId?.toLowerCase(), secret });
    return true;
  } catch { return false; }
}

type Outcome = "applied" | "no_change" | "ignored_stale" | "ignored_regression" | "rejected_mismatch" | "unknown_order" | "duplicate_payment" | "workspace_missing";

async function recordEvent(t: Q, key: string, snap: ProviderPayment, outcome: string, orderId: string | null, extra: Record<string, unknown> = {}) {
  await t.q(
    "insert into payment_events(event_key, provider_payment_id, order_id, outcome, detail) values ($1,$2,$3,$4,$5)",
    [key, snap.id, orderId, outcome, JSON.stringify({ status: snap.status, amount_cents: snap.amountCents, currency: snap.currency, live_mode: snap.liveMode, ...extra })],
  );
}

// Núcleo idempotente: se llama desde el webhook y desde la conciliación. Siempre parte de lo que el
// proveedor dice AHORA (consulta del recurso), nunca del cuerpo del webhook ni de la URL de retorno.
export async function applyPayment(snap: ProviderPayment, eventKey: string): Promise<{ outcome: Outcome; orderId: string | null }> {
  return tx(async (t) => {
    const n = now();
    const orderId = snap.externalReference && isUuid(snap.externalReference) ? snap.externalReference.toLowerCase() : null;
    const order = orderId
      ? await t.one<{ id: string; workspace_id: string | null; amount_cents: number; currency: string; access_days: number; environment: string; provider: string; status: string }>(
          "select id, workspace_id, amount_cents, currency, access_days, environment, provider, status from orders where id = $1 for update", [orderId])
      : undefined;
    if (!order) { await recordEvent(t, eventKey, snap, "unknown_order", null); return { outcome: "unknown_order" as Outcome, orderId: null }; }

    // Importe, moneda, vendedor, referencia y entorno deben coincidir con la orden creada por el servidor, y la orden
    // debe ser de la procedencia (proveedor + modo) de ESTA configuración y válida para el entorno declarado de la base.
    const e = env();
    const allowed = (await t.one<{ ok: boolean }>("select vb_order_allowed($1, $2) ok", [order.provider, order.environment]))?.ok;
    const bad = snap.amountCents !== order.amount_cents ? "amount"
      : snap.currency !== order.currency ? "currency"
      : snap.collectorId !== expectedCollector() ? "collector"
      : snap.liveMode !== (order.environment === "live") ? "environment"
      : order.environment !== e.orderEnvironment ? "order_environment"
      : order.provider !== e.paymentsProvider ? "order_provider"
      : !allowed ? "provenance" : null;
    if (bad) {
      await recordEvent(t, eventKey, snap, "rejected_mismatch", order.id, { field: bad });
      await logSecurity("payment_mismatch", { detail: { field: bad, order: order.id } }, t);
      return { outcome: "rejected_mismatch" as Outcome, orderId: order.id };
    }

    const prev = await t.one<{ id: string; status: PayStatus; provider_updated_at: Date | null }>(
      "select id, status, provider_updated_at from payments where provider_payment_id = $1 for update", [snap.id]);
    if (prev) {
      if (prev.provider_updated_at && snap.updatedAt < prev.provider_updated_at) {
        await recordEvent(t, eventKey, snap, "ignored_stale", order.id); return { outcome: "ignored_stale" as Outcome, orderId: order.id };
      }
      if (RANK[snap.status] < RANK[prev.status]) {
        await recordEvent(t, eventKey, snap, "ignored_regression", order.id, { from: prev.status });
        return { outcome: "ignored_regression" as Outcome, orderId: order.id };
      }
    } else {
      await t.q(
        "insert into payments(order_id, provider_payment_id, status, amount_cents, currency, collector_id, live_mode, provider_updated_at, provider) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [order.id, snap.id, snap.status, snap.amountCents, snap.currency, snap.collectorId, snap.liveMode, snap.updatedAt, order.provider],
      );
    }
    const before = prev?.status ?? null;
    if (prev) await t.q("update payments set status = $2, provider_updated_at = $3, updated_at = $4 where id = $1", [prev.id, snap.status, snap.updatedAt, n]);

    let outcome: Outcome = before === snap.status ? "no_change" : "applied";
    if (snap.status === "approved" && before !== "approved") {
      if (!order.workspace_id) {
        await t.q("update payments set needs_review = true, review_note = 'workspace_missing' where provider_payment_id = $1", [snap.id]);
        outcome = "workspace_missing";
      } else {
        const existing = await t.one("select id from access_periods where order_id = $1", [order.id]);
        if (existing) {
          // Segundo pago aprobado para la misma orden: queda registrado y marcado para revisión; no suma días.
          await t.q("update payments set needs_review = true, review_note = 'duplicate_approved_payment' where provider_payment_id = $1", [snap.id]);
          outcome = "duplicate_payment";
        } else {
          await grantPeriod(t, order.workspace_id, order.id, order.access_days, n, snap.id);
          await t.q("update orders set status = 'approved', updated_at = $2 where id = $1", [order.id, n]);
          await track(order.workspace_id, "first_payment", t);
        }
      }
    } else if ((snap.status === "refunded" || snap.status === "charged_back") && before !== snap.status) {
      // Solo se retira el periodo si ESTE pago fue el que lo financió; devolver un pago duplicado no toca el legítimo.
      if (await revokePeriod(t, order.id, snap.id, snap.status, n)) {
        await t.q("update orders set status = $2, updated_at = $3 where id = $1", [order.id, snap.status, n]);
      } else {
        // Este pago no financió ningún periodo. Si la orden no tiene otro pago aprobado ni periodo vigente
        // (p. ej. el primer evento que vimos ya era "devuelto"), la orden refleja ese estado; si los tiene, no se toca.
        await t.q("update payments set review_note = coalesce(review_note, 'refund_of_unfunded_payment') where provider_payment_id = $1", [snap.id]);
        const other = await t.one("select 1 x from payments where order_id = $1 and provider_payment_id <> $2 and status = 'approved'", [order.id, snap.id]);
        const live = await t.one("select 1 x from access_periods where order_id = $1 and revoked_at is null", [order.id]);
        if (!other && !live) await t.q("update orders set status = $2, updated_at = $3 where id = $1", [order.id, snap.status, n]);
      }
    }
    // Un intento rechazado/cancelado NO cierra la orden: la orden sigue abierta (hasta closes_at y su vigilancia) por si
    // el comprador reintenta con otro pago. Solo queda registrado como intento en payments.
    await recordEvent(t, eventKey, snap, outcome, order.id);
    return { outcome, orderId: order.id };
  });
}

// El periodo pagado empieza cuando termina todo el tiempo ya concedido (prueba o pagos previos):
// una compra anticipada conserva el tiempo restante. Un periodo por orden (índice único).
async function grantPeriod(t: Q, wsId: string, orderId: string, days: number, n: Date, paymentId: string) {
  await t.one("select id from workspaces where id = $1 for update", [wsId]);
  const last = await t.one<{ m: Date | null }>("select max(ends_at) m from valid_access_periods where workspace_id = $1", [wsId]);
  const start = last?.m && last.m > n ? last.m : n;
  await t.q(
    "insert into access_periods(workspace_id, kind, starts_at, ends_at, order_id, paid_at, funded_by_payment) values ($1,'paid',$2,$3,$4,$5,$6)",
    [wsId, start, addDays(start, days), orderId, n, paymentId],
  );
  // El derecho de acceso cambió: los avisos de retención de vencimientos anteriores dejan de valer (misma transacción).
  await syncCycles(t, wsId);
}

// Devolución/contracargo: invalida solo el periodo de esa orden y reacomoda los periodos futuros
// (los que ya empezaron no se tocan; los pagados legítimamente no se borran).
async function revokePeriod(t: Q, orderId: string, paymentId: string, reason: string, n: Date): Promise<boolean> {
  // Orden común de bloqueo (locks.ts): orden → ESPACIO → periodo. Los flujos que disparan límites toman el espacio y
  // luego el periodo (trigger de cuota), así que aquí el periodo se lee sin bloquear, se bloquea el espacio y solo
  // entonces se bloquea y revalida el periodo.
  const found = await t.one<{ id: string; workspace_id: string }>(
    "select id, workspace_id from access_periods where order_id = $1 and revoked_at is null and funded_by_payment = $2",
    [orderId, paymentId],
  );
  if (!found) return false;
  await t.one("select id from workspaces where id = $1 for update", [found.workspace_id]);
  const p = await t.one<{ id: string; workspace_id: string }>(
    "select id, workspace_id from access_periods where id = $1 and revoked_at is null for update",
    [found.id],
  );
  if (!p) return false;
  await t.q("update access_periods set revoked_at = $2, revoked_reason = $3 where id = $1", [p.id, n, reason]);
  const trial = await t.one<{ ends_at: Date }>("select ends_at from valid_access_periods where workspace_id = $1 and kind = 'trial'", [p.workspace_id]);
  const paid = await t.q<{ id: string; starts_at: Date; ends_at: Date; paid_at: Date }>(
    "select id, starts_at, ends_at, paid_at from valid_access_periods where workspace_id = $1 and kind = 'paid' order by paid_at, created_at",
    [p.workspace_id],
  );
  let prevEnd = trial?.ends_at ?? new Date(0);
  for (const x of paid) {
    if (x.starts_at <= n) { prevEnd = x.ends_at > prevEnd ? x.ends_at : prevEnd; continue; }
    const len = x.ends_at.getTime() - x.starts_at.getTime();
    const start = new Date(Math.max(x.paid_at.getTime(), prevEnd.getTime(), n.getTime()));
    const end = new Date(start.getTime() + len);
    if (start.getTime() !== x.starts_at.getTime()) await t.q("update access_periods set starts_at = $2, ends_at = $3 where id = $1", [x.id, start, end]);
    prevEnd = end;
  }
  await syncCycles(t, p.workspace_id);
  return true;
}

// Procesa una notificación ya verificada (firma) consultando el pago al proveedor.
export async function handlePaymentNotification(paymentId: string, requestId: string | null) {
  const snap = await provider().getPayment(paymentId);
  if (!snap) return { outcome: "payment_not_found" as const };
  return applyPayment(snap, `${requestId ?? "no-request-id"}:${paymentId}`);
}

// Conciliación iniciada por el servidor/propietario: no depende de que el usuario regrese a la página.
export async function reconcileOrder(wsId: string, orderId: string) {
  const o = await db.one<{ id: string }>("select id from orders where id = $1 and workspace_id = $2", [orderId, wsId]);
  if (!o) throw notFound();
  const found = await provider().findByReference(o.id);
  const outs = [];
  for (const p of found) outs.push(await applyPayment(p, `reconcile:${p.id}`));
  return outs;
}

export type OrderRow = {
  id: string; amount_cents: number; currency: string; status: string; environment: string; provider: string; created_at: Date;
  closes_at: Date; failed_attempts: number; refund_ref: string | null; refund_status: string | null;
};
// Consulta manual del propietario: solo órdenes que aún pueden recibir o haber recibido un pago (pending/expired).
// El tope vive AQUÍ (servicio compartido) y no en cada entrada: el botón «Revisar estado» y la visita de retorno del
// pago (/app/cuenta?orden=…) consumen el MISMO presupuesto por espacio.
export const RECONCILE_LIMIT = { windowSec: 3600, max: 30 };
export async function reconcileOwnOrder(wsId: string, orderId: string) {
  const o = await db.one<{ status: string }>("select status from orders where id = $1 and workspace_id = $2", [orderId, wsId]);
  if (!o) throw notFound();
  if (!isOrderConsultable(o.status)) throw new DomainError("reconcile_not_applicable", 409);
  if (!(await rateLimit(`reconcile:${wsId}`, RECONCILE_LIMIT.windowSec, RECONCILE_LIMIT.max))) {
    await logSecurity("rate_limited", { detail: { action: "reconcile" } });
    throw new DomainError("rate_limited", 429);
  }
  return reconcileOrder(wsId, orderId);
}

export const listOrders = (wsId: string) =>
  db.q<OrderRow>(
    `select o.id, o.amount_cents, o.currency, o.status, o.environment, o.provider, o.created_at, o.closes_at,
            (select count(*)::int from payments p where p.order_id = o.id and p.status in ('rejected', 'cancelled')) failed_attempts,
            (select ref from refund_requests r where r.order_id = o.id order by r.created_at desc limit 1) refund_ref,
            (select status from refund_requests r where r.order_id = o.id order by r.created_at desc limit 1) refund_status
       from orders o where o.workspace_id = $1 order by o.created_at desc limit 50`,
    [wsId],
  );

// Una orden "pending" puede seguir recibiendo pagos hasta closes_at; después se vigila OPS.lateWatchDays y se cierra.
// Los casos tardíos ("expired") siguen siendo consultables a mano desde la cuenta.
export const isOrderConsultable = (status: string) => status === "pending" || status === "expired";

// Solicitud de reembolso: solo se registra y se muestra su estado. No se ejecutan devoluciones reales aquí.
export async function requestRefund(wsId: string, orderId: string, reason: unknown) {
  const text = cleanText(reason, 2000, "reason", { required: true, multiline: true });
  const o = await db.one<{ id: string; status: string }>("select id, status from orders where id = $1 and workspace_id = $2", [orderId, wsId]);
  if (!o) throw notFound();
  if (o.status !== "approved") throw new DomainError("refund_not_applicable", 409);
  try {
    const r = await db.one<{ ref: string }>("insert into refund_requests(order_id, workspace_id, reason) values ($1,$2,$3) returning ref", [o.id, wsId, text]);
    return r!.ref;
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new DomainError("refund_already_open", 409);
    throw e;
  }
}
