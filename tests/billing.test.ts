import { afterAll, afterEach, describe, expect, it } from "vitest";
import { PLAN, addDays } from "@/lib/limits";
import { applyPayment, createOrder, handlePaymentNotification, reconcileOrder, requestRefund, verifyWebhookSignature } from "@/server/billing";
import { setClock } from "@/server/clock";
import { closePool, db } from "@/server/db";
import { signWebhook } from "@/server/devpay";
import { JOBS } from "@/server/jobs";
import { loadAccess } from "@/server/workspace";
import { makeOwner, resetClock, sql } from "./helpers";

afterAll(closePool);
afterEach(resetClock);

type P = { order?: string; status?: string; amount?: number; currency?: string; collector?: string; live?: boolean; updated?: Date };
// Fila del "proveedor" (simulador local): lo que devolvería GET /v1/payments/{id}.
async function providerPayment(orderId: string, o: P = {}) {
  const r = await sql(
    "insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id, live_mode, date_last_updated) values ($1,$2,$3,$4,$5,$6,$7) returning id",
    [o.order ?? orderId, o.status ?? "approved", o.amount ?? PLAN.priceCents, o.currency ?? "MXN", o.collector ?? "1000001", o.live ?? false, o.updated ?? new Date()],
  );
  return String(r[0].id);
}
const setProvider = (id: string, status: string, updated: Date) => sql("update dev_provider_payments set status = $2, date_last_updated = $3 where id = $1", [id, status, updated]);
async function buyer() {
  const o = await makeOwner("comprador");
  const { orderId } = await createOrder(o.ws, o.userId);
  return { ...o, orderId };
}
const periods = (wsId: string) => sql("select kind, starts_at, ends_at, revoked_at, order_id from access_periods where workspace_id = $1 order by starts_at", [wsId]);
const paidPeriods = async (wsId: string) => (await periods(wsId)).filter((p) => p.kind === "paid");
const day = (d: Date, base: Date) => Math.round((d.getTime() - base.getTime()) / 86_400_000);

describe("firma del webhook (Mercado Pago, esquema oficial)", () => {
  const secret = "dev-webhook-secret-local-only";
  const base = { xRequestId: "req-1", dataId: "123456" };
  it("acepta la firma correcta y rechaza ausente, secreto ajeno, id o request-id alterados", () => {
    expect(verifyWebhookSignature({ ...base, xSignature: signWebhook(secret, "123456", "req-1") })).toBe(true);
    expect(verifyWebhookSignature({ ...base, xSignature: null })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xSignature: "" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xSignature: signWebhook("otro-secreto", "123456", "req-1") })).toBe(false);
    expect(verifyWebhookSignature({ ...base, dataId: "999999", xSignature: signWebhook(secret, "123456", "req-1") })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xRequestId: "req-2", xSignature: signWebhook(secret, "123456", "req-1") })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xSignature: "ts=1,v1=00" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xSignature: "basura" })).toBe(false);
  });
});

describe("orden y precio los fija el servidor", () => {
  it("importe, moneda, días y entorno salen de la configuración, vinculados al propietario", async () => {
    const b = await buyer();
    const o = (await sql("select * from orders where id = $1", [b.orderId]))[0];
    expect([o.amount_cents, o.currency, o.access_days, o.environment, o.status, o.owner_user_id, o.workspace_id]).toEqual([24900, "MXN", 30, "test", "pending", b.userId, b.ws.id]);
    expect(o.init_point).toContain("/dev/mp/checkout?order=" + b.orderId);
  });
});

describe("el acceso solo lo concede un pago aprobado y verificado contra el proveedor", () => {
  const rejected: [string, P, string][] = [
    ["importe manipulado", { amount: 100 }, "amount"],
    ["moneda incorrecta", { currency: "USD" }, "currency"],
    ["vendedor distinto", { collector: "999999" }, "collector"],
    ["entorno distinto (live_mode en una orden de prueba)", { live: true }, "environment"],
  ];
  for (const [name, o, field] of rejected) {
    it(`no activa: ${name}`, async () => {
      const b = await buyer();
      const id = await providerPayment(b.orderId, o);
      const r = await handlePaymentNotification(id, "req");
      expect(r).toMatchObject({ outcome: "rejected_mismatch" });
      expect(await periods(b.ws.id)).toHaveLength(1); // solo la prueba
      expect((await loadAccess(b.ws.id)).tier).toBe("trial");
      expect((await sql("select detail from payment_events where provider_payment_id = $1", [id]))[0].detail.field).toBe(field);
      expect((await sql("select count(*)::int n from payments where provider_payment_id = $1", [id]))[0].n).toBe(0);
    });
  }
  it("no activa: pago pendiente, rechazado, referencia desconocida o pago inexistente", async () => {
    const b = await buyer();
    for (const status of ["pending", "in_process", "rejected", "cancelled"]) {
      await handlePaymentNotification(await providerPayment(b.orderId, { status }), "r");
    }
    expect(await paidPeriods(b.ws.id)).toHaveLength(0);
    const stranger = await providerPayment("00000000-0000-4000-8000-000000000000");
    expect(await handlePaymentNotification(stranger, "r")).toMatchObject({ outcome: "unknown_order" });
    expect(await handlePaymentNotification("424242", "r")).toMatchObject({ outcome: "payment_not_found" });
    // un intento rechazado/cancelado NO cierra la orden: sigue abierta por si el comprador reintenta
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("pending");
  });
  it("conciliar una orden pendiente desde el servidor concede el acceso sin depender del retorno del navegador", async () => {
    const b = await buyer();
    await providerPayment(b.orderId, { status: "approved" });
    expect(await paidPeriods(b.ws.id)).toHaveLength(0);
    await reconcileOrder(b.ws.id, b.orderId);
    await reconcileOrder(b.ws.id, b.orderId); // idempotente
    expect(await paidPeriods(b.ws.id)).toHaveLength(1);
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("approved");
  });
});

describe("idempotencia y concurrencia", () => {
  it("el mismo webhook válido repetido y concurrente concede un único periodo de 30 días", async () => {
    const b = await buyer();
    const id = await providerPayment(b.orderId);
    for (let i = 0; i < 3; i++) await handlePaymentNotification(id, `seq-${i}`);
    await Promise.all(Array.from({ length: 8 }, (_, i) => handlePaymentNotification(id, `par-${i}`)));
    const paid = await paidPeriods(b.ws.id);
    expect(paid).toHaveLength(1);
    expect(day(paid[0].ends_at, paid[0].starts_at)).toBe(30);
    expect((await sql("select count(*)::int n from payments where order_id = $1", [b.orderId]))[0].n).toBe(1);
    expect((await sql("select count(*)::int n from payment_events where provider_payment_id = $1", [id]))[0].n).toBe(11); // todos auditados
    expect((await sql("select count(*)::int n from analytics_events where workspace_id = $1 and name = 'first_payment'", [b.ws.id]))[0].n).toBe(1);
  });
  it("un segundo pago aprobado para la misma orden no suma días y queda marcado para revisión", async () => {
    const b = await buyer();
    await handlePaymentNotification(await providerPayment(b.orderId), "a");
    const second = await providerPayment(b.orderId);
    expect(await handlePaymentNotification(second, "b")).toMatchObject({ outcome: "duplicate_payment" });
    expect(await paidPeriods(b.ws.id)).toHaveLength(1);
    expect((await sql("select needs_review from payments where provider_payment_id = $1", [second]))[0].needs_review).toBe(true);
  });
});

describe("renovación anticipada, devolución y eventos desordenados", () => {
  it("una compra durante la prueba conserva el tiempo de prueba; una compra anticipada conserva el tiempo pagado", async () => {
    const t0 = new Date("2026-03-01T12:00:00Z");
    setClock(t0);
    const b = await buyer();
    expect((await loadAccess(b.ws.id, t0)).trialEndsAt).toEqual(addDays(t0, 7));
    setClock(addDays(t0, 3));
    await handlePaymentNotification(await providerPayment(b.orderId), "1");
    let p = await paidPeriods(b.ws.id);
    expect(day(p[0].starts_at, t0)).toBe(7); // empieza donde termina la prueba (se conservan los 4 días restantes)
    expect(day(p[0].ends_at, t0)).toBe(37);
    expect((await loadAccess(b.ws.id, addDays(t0, 3))).tier).toBe("paid"); // límites de pago desde la compra
    // segunda compra anticipada, día 10: se encadena al final del periodo ya pagado
    setClock(addDays(t0, 10));
    const o2 = (await createOrder(b.ws, b.userId)).orderId;
    await handlePaymentNotification(await providerPayment(o2), "2");
    p = await paidPeriods(b.ws.id);
    expect([day(p[1].starts_at, t0), day(p[1].ends_at, t0)]).toEqual([37, 67]);
    const acc = await loadAccess(b.ws.id, addDays(t0, 10));
    expect(day(acc.accessEndsAt!, t0)).toBe(67);
    expect(day(acc.graceEndsAt!, t0)).toBe(97);
    expect((await loadAccess(b.ws.id, addDays(t0, 68))).tier).toBe("expired");
  });

  it("devolución: invalida solo su periodo, conserva otros pagos legítimos y no se revive con eventos tardíos", async () => {
    const t0 = new Date("2026-03-01T12:00:00Z");
    setClock(t0);
    const b = await buyer();
    const pay1 = await providerPayment(b.orderId, { updated: t0 });
    await handlePaymentNotification(pay1, "1"); // periodo 1: días 7-37 (trial 0-7)
    const o2 = (await createOrder(b.ws, b.userId)).orderId;
    await handlePaymentNotification(await providerPayment(o2, { updated: t0 }), "2"); // periodo 2: 37-67
    setClock(addDays(t0, 10));
    await setProvider(pay1, "refunded", addDays(t0, 10));
    expect(await handlePaymentNotification(pay1, "3")).toMatchObject({ outcome: "applied" });
    const p = await paidPeriods(b.ws.id);
    expect(p.filter((x) => x.revoked_at)).toHaveLength(1);
    const alive = p.find((x) => !x.revoked_at)!;
    expect(day(alive.ends_at, alive.starts_at)).toBe(30); // el pago legítimo conserva sus 30 días
    expect(day(alive.starts_at, t0)).toBe(10); // y se acomoda: el periodo devuelto ya no ocupa tiempo
    expect((await loadAccess(b.ws.id, addDays(t0, 10))).tier).toBe("paid");
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("refunded");
    // eventos tardíos o repetidos: ni "approved" más viejo ni más nuevo reviven un pago devuelto
    await setProvider(pay1, "approved", addDays(t0, 5));
    expect(await handlePaymentNotification(pay1, "4")).toMatchObject({ outcome: "ignored_stale" });
    await setProvider(pay1, "approved", addDays(t0, 20));
    expect(await handlePaymentNotification(pay1, "5")).toMatchObject({ outcome: "ignored_regression" });
    expect((await paidPeriods(b.ws.id)).filter((x) => !x.revoked_at)).toHaveLength(1);
    expect((await sql("select status from payments where provider_payment_id = $1", [pay1]))[0].status).toBe("refunded");
  });

  it("contracargo invalida el periodo igual que una devolución", async () => {
    const b = await buyer();
    const id = await providerPayment(b.orderId);
    await handlePaymentNotification(id, "1");
    expect((await loadAccess(b.ws.id)).tier).toBe("paid");
    await setProvider(id, "charged_back", addDays(new Date(), 1));
    await handlePaymentNotification(id, "2");
    expect((await loadAccess(b.ws.id)).tier).toBe("trial");
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("charged_back");
  });

  it("evento desordenado: si el primer evento visto ya es 'devuelto', un 'aprobado' posterior jamás concede acceso", async () => {
    const b = await buyer();
    const t = new Date();
    const id = await providerPayment(b.orderId, { status: "refunded", updated: addDays(t, 2) });
    await handlePaymentNotification(id, "late-refund-first");
    await setProvider(id, "approved", addDays(t, 1));
    await handlePaymentNotification(id, "old-approval");
    expect(await paidPeriods(b.ws.id)).toHaveLength(0);
    expect((await loadAccess(b.ws.id)).tier).toBe("trial");
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("refunded"); // no se queda en "pendiente"
  });
});

describe("solicitud de reembolso", () => {
  it("solo para órdenes aprobadas propias; una abierta por orden; no ejecuta devoluciones", async () => {
    const b = await buyer();
    await expect(requestRefund(b.ws.id, b.orderId, "no me sirvió")).rejects.toMatchObject({ code: "refund_not_applicable" });
    await handlePaymentNotification(await providerPayment(b.orderId), "1");
    const ref = await requestRefund(b.ws.id, b.orderId, "no me sirvió");
    expect(ref).toMatch(/^RF-/);
    await expect(requestRefund(b.ws.id, b.orderId, "otra vez")).rejects.toMatchObject({ code: "refund_already_open" });
    expect((await sql("select status from refund_requests where ref = $1", [ref]))[0].status).toBe("requested");
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("approved"); // nada se devolvió
    void db; void applyPayment;
  });
});

describe("revisión de Codex: pagos duplicados, devoluciones y conciliación", () => {
  it("devolver un pago DUPLICADO no retira el periodo del pago legítimo ni marca la orden como devuelta; devolver el legítimo sí", async () => {
    const b = await buyer();
    const legit = await providerPayment(b.orderId);
    await handlePaymentNotification(legit, "1");
    const dup = await providerPayment(b.orderId);
    expect(await handlePaymentNotification(dup, "2")).toMatchObject({ outcome: "duplicate_payment" });
    await setProvider(dup, "refunded", addDays(new Date(), 1));
    await handlePaymentNotification(dup, "3");
    expect((await paidPeriods(b.ws.id)).filter((p) => !p.revoked_at)).toHaveLength(1);
    expect((await loadAccess(b.ws.id)).tier).toBe("paid");
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("approved");
    expect((await sql("select status, review_note from payments where provider_payment_id = $1", [dup]))[0]).toMatchObject({ status: "refunded" });
    await setProvider(legit, "refunded", addDays(new Date(), 2));
    await handlePaymentNotification(legit, "4");
    expect((await paidPeriods(b.ws.id)).filter((p) => !p.revoked_at)).toHaveLength(0);
    expect((await loadAccess(b.ws.id)).tier).toBe("trial");
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("refunded");
  });

  it("los periodos pagados exigen un pago financiador (restricción de base de datos)", async () => {
    const b = await buyer();
    await expect(sql("insert into access_periods(workspace_id, kind, starts_at, ends_at, order_id, paid_at) values ($1,'paid', now(), now() + interval '1 day', $2, now())", [b.ws.id, b.orderId])).rejects.toThrow(/access_periods_paid_has_funder/);
  });

  it("el job de conciliación también detecta una devolución cuyo webhook se perdió (órdenes aprobadas recientes)", async () => {
    const b = await buyer();
    const id = await providerPayment(b.orderId);
    await handlePaymentNotification(id, "1");
    expect((await loadAccess(b.ws.id)).tier).toBe("paid");
    await setProvider(id, "refunded", addDays(new Date(), 1)); // el proveedor devolvió; nunca llegó el webhook
    setClock(new Date(Date.now() + 10 * 60_000)); // la orden aprobada ya está "vencida" para la vigilancia
    expect(await JOBS.reconcile()).toMatchObject({ reviewed: expect.any(Number) });
    expect((await loadAccess(b.ws.id)).tier).toBe("trial");
    expect((await sql("select status from orders where id = $1", [b.orderId]))[0].status).toBe("refunded");
  });
});
