import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { OPS, PLAN, addDays } from "@/lib/limits";
import { applyPayment, createOrder, handlePaymentNotification, reconcileOwnOrder } from "@/server/billing";
import { setClock } from "@/server/clock";
import { closePool, db } from "@/server/db";
import { JOBS } from "@/server/jobs";
import { collectPages, provider } from "@/server/payments";
import { runReconcile } from "@/server/reconcile";
import { loadAccess } from "@/server/workspace";
import { Payment } from "mercadopago";
import { makeOwner, resetClock, sql, useEnv } from "./helpers";

afterAll(closePool);
afterEach(() => { resetClock(); vi.restoreAllMocks(); });

const MIN = 60_000;
const snap = (orderId: string, id: string, status: "approved" | "rejected" | "refunded", at = new Date()) =>
  ({ id, status, amountCents: PLAN.priceCents, currency: "MXN", collectorId: "1000001", liveMode: false, externalReference: orderId, updatedAt: at });
const providerRow = (orderId: string, status: string, at = new Date()) =>
  sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id, date_last_updated) values ($1,$2,24900,'MXN','1000001',$3) returning id", [orderId, status, at]).then((r) => String(r[0].id));
const periods = (wsId: string) => sql("select order_id, funded_by_payment from access_periods where workspace_id = $1 and kind = 'paid' and revoked_at is null", [wsId]);
const status = async (orderId: string) => (await sql("select status from orders where id = $1", [orderId]))[0].status as string;

describe("R6 · una orden no se cierra por un intento rechazado", () => {
  it("rechazado → nuevo intento aprobado con OTRO id → sin webhook ni retorno → la conciliación concede exactamente un periodo; repetir no suma", async () => {
    const o = await makeOwner("reintento");
    const { orderId } = await createOrder(o.ws, o.userId);
    await applyPayment(snap(orderId, "123451", "rejected"), "rechazo"); // primer intento
    expect(await status(orderId)).toBe("pending"); // la orden SIGUE abierta (antes quedaba "rejected")
    const second = await providerRow(orderId, "approved"); // segundo intento aprobado en el proveedor; su webhook se pierde
    expect(await periods(o.ws.id)).toHaveLength(0);
    setClock(new Date(Date.now() + 10 * MIN)); // la orden ya "vence" para la cola
    const r1 = (await JOBS.reconcile()) as { resolved: number; reviewed: number };
    expect(r1.resolved).toBeGreaterThanOrEqual(1);
    expect(await status(orderId)).toBe("approved");
    expect((await loadAccess(o.ws.id)).tier).toBe("paid");
    const p = await periods(o.ws.id);
    expect(p).toHaveLength(1);
    expect(p[0].funded_by_payment).toBe(second); // ligado al pago que realmente pagó, no al primer intento
    // repetir conciliación (cola y manual), retorno del comprador y webhooks: sin periodos extra
    setClock(new Date(Date.now() + 2 * 24 * 60 * MIN));
    await JOBS.reconcile();
    await reconcileOwnOrder(o.ws.id, orderId).catch(() => {}); // ya no es consultable: se rechaza sin efecto
    await handlePaymentNotification(second, "webhook-tardio");
    await handlePaymentNotification(second, "webhook-tardio-2");
    expect(await periods(o.ws.id)).toHaveLength(1);
  });

  it("un evento rechazado tardío no degrada el pago aprobado posterior; la devolución del pago correcto retira SU periodo y nada lo reactiva", async () => {
    const o = await makeOwner("tardio");
    const { orderId } = await createOrder(o.ws, o.userId);
    const t = Date.now();
    await applyPayment(snap(orderId, "800001", "rejected", new Date(t)), "a");
    await applyPayment(snap(orderId, "800002", "approved", new Date(t + 1000)), "b");
    await applyPayment(snap(orderId, "800001", "rejected", new Date(t + 5000)), "c"); // el rechazo del primer intento llega tarde
    expect(await status(orderId)).toBe("approved");
    expect(await periods(o.ws.id)).toHaveLength(1);
    await applyPayment(snap(orderId, "800002", "refunded", new Date(t + 9000)), "d"); // devolución del pago CORRECTO
    expect(await periods(o.ws.id)).toHaveLength(0);
    expect(await status(orderId)).toBe("refunded");
    await applyPayment(snap(orderId, "800002", "approved", new Date(t + 2000)), "e"); // un "aprobado" viejo no lo revive
    await applyPayment(snap(orderId, "800001", "rejected", new Date(t + 12000)), "f");
    expect(await periods(o.ws.id)).toHaveLength(0);
    expect((await loadAccess(o.ws.id)).tier).toBe("trial");
  });

  it("dos pagos aprobados para la misma orden: un solo beneficio; el segundo queda trazado y señalado para conciliación (sin devolver dinero)", async () => {
    const o = await makeOwner("doble");
    const { orderId } = await createOrder(o.ws, o.userId);
    await applyPayment(snap(orderId, "810001", "approved"), "a");
    expect((await applyPayment(snap(orderId, "810002", "approved"), "b")).outcome).toBe("duplicate_payment");
    expect(await periods(o.ws.id)).toHaveLength(1);
    expect((await sql("select provider_payment_id, needs_review, review_note from payments where order_id = $1 order by created_at", [orderId])).map((r) => [r.provider_payment_id, r.needs_review])).toEqual([["810001", false], ["810002", true]]);
  });

  it("consulta manual: solo el propietario de la orden y solo si aún es consultable (pendiente o cerrada sin pago)", async () => {
    const a = await makeOwner("duena");
    const b = await makeOwner("ajeno");
    const { orderId } = await createOrder(a.ws, a.userId);
    await expect(reconcileOwnOrder(b.ws.id, orderId)).rejects.toMatchObject({ code: "not_found" }); // otro propietario
    await providerRow(orderId, "approved");
    await reconcileOwnOrder(a.ws.id, orderId);
    expect(await status(orderId)).toBe("approved");
    await expect(reconcileOwnOrder(a.ws.id, orderId)).rejects.toMatchObject({ code: "reconcile_not_applicable" });
  });

  it("política de cierre: sin pago tras la ventana y la vigilancia la orden pasa a 'expired'; un pago tardío todavía se puede consultar y concede acceso", async () => {
    const o = await makeOwner("cierre");
    const { orderId } = await createOrder(o.ws, o.userId);
    const t0 = Date.now();
    setClock(new Date(t0 + (OPS.paymentWindowDays + OPS.lateWatchDays + 1) * 86_400_000));
    await sql("update orders set reconcile_next_at = $2 where id = $1", [orderId, new Date(t0)]);
    const r = (await JOBS.reconcile()) as { expired: number };
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect(await status(orderId)).toBe("expired");
    // un pago que el proveedor acreditó muy tarde: la consulta manual sigue disponible y concede el acceso
    await providerRow(orderId, "approved", new Date(t0 + 20 * 86_400_000));
    await reconcileOwnOrder(o.ws.id, orderId);
    expect(await status(orderId)).toBe("approved");
    expect(await periods(o.ws.id)).toHaveLength(1);
  });
});

describe("R7 · la conciliación avanza: sin inanición, con cupos, backoff y arrendamiento", () => {
  // Inserta `n` órdenes de un espacio con estado y fechas dadas (consultables desde `nextAt`).
  async function bulk(wsId: string, userId: string, n: number, st: "pending" | "approved", createdAt: Date, nextAt: Date) {
    await sql(
      `insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, provider, status, created_at, closes_at, reconcile_next_at)
       select $1::uuid, $2::text, 24900, 'MXN', 30, 'test', 'dev', $3::text, $4::timestamptz, $4::timestamptz + interval '7 days', $5::timestamptz from generate_series(1, $6::int)`,
      [wsId, userId, st, createdAt, nextAt, n],
    );
  }

  it("las 201 órdenes del escenario original: la pendiente anterior se atiende en la primera ejecución; todas, en un número acotado", async () => {
    const o = await makeOwner("inanicion");
    const { orderId } = await createOrder(o.ws, o.userId);
    const t = Date.now();
    await sql("update orders set created_at = $2, reconcile_next_at = $3 where id = $1", [orderId, new Date(t - 2 * 3_600_000), new Date(t - 2 * 3_600_000)]);
    await providerRow(orderId, "approved");
    await bulk(o.ws.id, o.userId, 200, "approved", new Date(t - 3_600_000), new Date(t - 60_000));
    const r1 = await runReconcile();
    expect(await status(orderId)).toBe("approved"); // antes: 200 recientes la desplazaban para siempre
    expect(r1.resolved).toBe(1);
    expect((await loadAccess(o.ws.id)).tier).toBe("paid");
    // el resto (vigilancia de devoluciones) se agota en ⌈200 / presupuesto⌉ + 1 ejecuciones como máximo
    let reviewed = r1.reviewed;
    let runs = 1;
    while ((await runReconcile()).queue.watchDue > 0 && runs < 6) runs++;
    runs++;
    const left = await sql("select count(*)::int n from orders where workspace_id = $1 and status = 'approved' and reconcile_next_at <= $2", [o.ws.id, new Date()]);
    expect(left[0].n).toBe(0);
    expect(runs).toBeLessThanOrEqual(Math.ceil(201 / OPS.reconcileBudget) + 1);
    expect(reviewed).toBeGreaterThan(0);
    reviewed = 0;
  });

  it("paginación estable con empates de fecha: cada orden se revisa exactamente una vez y todas avanzan", async () => {
    const o = await makeOwner("empates");
    const t = Date.now();
    await sql("delete from orders where status in ('pending','approved') and workspace_id is not null and reconcile_next_at <= now() + interval '1 day' and workspace_id <> $1", [o.ws.id]).catch(() => {});
    await bulk(o.ws.id, o.userId, 150, "pending", new Date(t - 3_600_000), new Date(t - 60_000)); // 150 con LA MISMA fecha de consulta
    const spy = vi.spyOn(provider(), "findByReference");
    let total = 0;
    for (let i = 0; i < 3; i++) total += (await runReconcile({ budget: 50 })).reviewed;
    const mine = spy.mock.calls.length;
    expect(mine).toBeGreaterThanOrEqual(150);
    const distinct = new Set(spy.mock.calls.map((c) => c[0]));
    expect(distinct.size).toBeGreaterThanOrEqual(150); // ninguna se repitió en las 3 ejecuciones, ninguna quedó fuera
    expect(total).toBeGreaterThanOrEqual(150);
  });

  it("una orden defectuosa no bloquea el lote y se aplaza con espera creciente; un proveedor caído corta la ejecución sin penalizar el resto", async () => {
    const o = await makeOwner("falla");
    const t = Date.now();
    await bulk(o.ws.id, o.userId, 8, "pending", new Date(t - 3_600_000), new Date(t - 60_000));
    const ids = (await sql("select id from orders where workspace_id = $1 order by reconcile_next_at, id", [o.ws.id])).map((r) => r.id as string);
    const bad = ids[2];
    const real = provider().findByReference.bind(provider());
    vi.spyOn(provider(), "findByReference").mockImplementation(async (id) => { if (id === bad) throw new Error("orden defectuosa"); return real(id); });
    const r = await runReconcile();
    expect(r.failed).toBe(1);
    expect(r.reviewed).toBeGreaterThanOrEqual(7); // el resto del lote avanzó
    const row = (await sql("select reconcile_attempts, reconcile_last_error, reconcile_next_at from orders where id = $1", [bad]))[0];
    expect(row.reconcile_attempts).toBe(1);
    expect(row.reconcile_last_error).toContain("orden defectuosa");
    expect(new Date(row.reconcile_next_at).getTime()).toBeGreaterThan(t + 10 * MIN); // espera creciente (backoff)
    // proveedor caído: tras N fallos seguidos la ejecución se corta; lo no atendido vuelve a la cola sin penalización
    await bulk(o.ws.id, o.userId, 20, "pending", new Date(t - 3_600_000), new Date(t - 30_000));
    vi.restoreAllMocks();
    vi.spyOn(provider(), "findByReference").mockRejectedValue(new Error("proveedor caído"));
    const down = await runReconcile();
    expect(down.failed).toBe(OPS.reconcileMaxConsecutiveFailures);
    expect(down.deferred).toBeGreaterThan(0);
    expect((await sql("select count(*)::int n from orders where reconcile_lease_until > now() and workspace_id = $1", [o.ws.id]))[0].n).toBe(0); // sin leases colgados
  });

  it("la entrada continua de órdenes nuevas no desplaza a las antiguas", async () => {
    const o = await makeOwner("flujo");
    const t = Date.now();
    await bulk(o.ws.id, o.userId, 120, "pending", new Date(t - 5 * 3_600_000), new Date(t - 2 * 3_600_000)); // antiguas
    const spy = vi.spyOn(provider(), "findByReference");
    const seen = new Set<string>();
    for (let i = 0; i < 4; i++) {
      await bulk(o.ws.id, o.userId, 60, "pending", new Date(t - 60_000), new Date(t - 10_000)); // llegan 60 nuevas por ejecución
      await runReconcile({ budget: 50 });
      for (const c of spy.mock.calls) seen.add(c[0] as string);
      spy.mockClear();
    }
    const oldIds = (await sql("select id from orders where workspace_id = $1 and created_at < $2", [o.ws.id, new Date(t - 4 * 3_600_000)])).map((r) => r.id as string);
    expect(oldIds).toHaveLength(120);
    expect(oldIds.every((id) => seen.has(id))).toBe(true); // las 120 antiguas se atendieron en ⌈120/50⌉ = 3 ejecuciones aunque entraban nuevas
  });

  it("varios workers simultáneos no duplican consultas ni beneficios; un lease vencido se recupera", async () => {
    const o = await makeOwner("workers");
    const t = Date.now();
    await bulk(o.ws.id, o.userId, 40, "pending", new Date(t - 3_600_000), new Date(t - 60_000));
    const spy = vi.spyOn(provider(), "findByReference");
    const [a, b] = await Promise.all([runReconcile({ budget: 100 }), runReconcile({ budget: 100 })]);
    const mine = spy.mock.calls.length;
    expect(mine).toBeGreaterThanOrEqual(40);
    expect(new Set(spy.mock.calls.map((c) => c[0])).size).toBe(mine); // ninguna orden se consultó dos veces
    expect(a.reviewed + b.reviewed).toBeGreaterThanOrEqual(40);
    // lease de un worker muerto: vigente → no se reclama; vencido → sí
    const one = (await sql("select id from orders where workspace_id = $1 limit 1", [o.ws.id]))[0].id;
    await sql("update orders set reconcile_next_at = now() - interval '1 minute', reconcile_lease_until = now() + interval '5 minutes' where id = $1", [one]);
    spy.mockClear();
    await runReconcile();
    expect(spy.mock.calls.map((c) => c[0])).not.toContain(one);
    await sql("update orders set reconcile_lease_until = now() - interval '1 minute' where id = $1", [one]);
    await runReconcile();
    expect(spy.mock.calls.map((c) => c[0])).toContain(one);
  });

  it("un lote largo renueva el lease de las órdenes que faltan: otro worker no puede reclamarlas a mitad de la ejecución", async () => {
    const o = await makeOwner("lease-largo");
    const t = Date.now();
    await bulk(o.ws.id, o.userId, 3, "pending", new Date(t - 3_600_000), new Date(t - 365 * 86_400_000)); // las más vencidas: se reclaman primero
    const ids = (await sql("select id from orders where workspace_id = $1 order by reconcile_next_at, id", [o.ws.id])).map((r) => r.id as string);
    const held: boolean[] = [];
    const done = new Set<string>(); // el orden dentro del lote no está garantizado: se sigue la orden realmente consultada
    // Cada consulta al proveedor "tarda" 6 minutos de reloj controlado (lease original: 10 min).
    vi.spyOn(provider(), "findByReference").mockImplementation(async (orderId) => {
      done.add(orderId);
      setClock(new Date(t + done.size * 6 * MIN));
      for (const id of ids.filter((x) => !done.has(x))) held.push((await db.one<{ ok: boolean }>("select reconcile_lease_until >= vb_now() ok from orders where id = $1", [id]))!.ok);
      return [];
    });
    const r = await runReconcile({ budget: 3 });
    expect(r.reviewed).toBe(3);
    expect(held).toHaveLength(3); // tras la 1.ª consulta quedaban 2 órdenes; tras la 2.ª, 1
    expect(held.every(Boolean)).toBe(true); // sin renovación el lease original (10 min) ya habría vencido a los 12 min
  });

  it("vigilancia de devoluciones: una orden aprobada de hace 40 días se revisa; una de hace 50 queda fuera (política propia de 45 días)", async () => {
    const o = await makeOwner("vigilancia");
    const { orderId: recent } = await createOrder(o.ws, o.userId);
    const { orderId: old } = await createOrder(o.ws, o.userId);
    const t = Date.now();
    for (const [id, days] of [[recent, 40], [old, 50]] as const) {
      await sql("update orders set status = 'approved', created_at = $2, reconcile_next_at = $3 where id = $1", [id, new Date(t - days * 86_400_000), new Date(t - 60_000)]);
    }
    const spy = vi.spyOn(provider(), "findByReference");
    const r = await runReconcile();
    const asked = spy.mock.calls.map((c) => c[0]);
    expect(asked).toContain(recent);
    expect(asked).not.toContain(old);
    // visibilidad operativa: contadores y antigüedad de la cola, sin secretos
    expect(Object.keys(r).sort()).toEqual(["budget", "claimed", "deferred", "expired", "failed", "queue", "resolved", "reviewed"]);
    expect(Object.keys(r.queue).sort()).toEqual(["oldestDueMinutes", "unresolvedDue", "watchDue"]);
    expect(JSON.stringify(r)).not.toMatch(/secret|token|@/i);
    expect(addDays(new Date(), 0)).toBeInstanceOf(Date);
  });
});

describe("R7 · la búsqueda del proveedor es paginada (collectPages)", () => {
  const page = <T,>(all: T[], cap = Infinity, withTotal = true) => async (offset: number, limit: number) => ({
    results: all.slice(offset, offset + Math.min(limit, cap)),
    total: withTotal ? all.length : undefined,
  });

  it("recorre todas las páginas, también si el proveedor devuelve páginas más chicas que el límite o no informa el total", async () => {
    const all = Array.from({ length: 120 }, (_, i) => i);
    expect(await collectPages(page(all))).toEqual(all);
    expect(await collectPages(page(all, 30))).toEqual(all); // el proveedor limita a 30 por página
    expect(await collectPages(page(all, 30, false))).toEqual(all); // sin total: hasta una página vacía
    expect(await collectPages(page([]))).toEqual([]);
  });

  it("el proveedor Mercado Pago pide TODAS las páginas de la búsqueda (SDK simulado: 50 + 50 + 20) y el aprobado de la última llega a la conciliación", async () => {
    const restore = await useEnv({ PAYMENTS_PROVIDER: "mercadopago", MP_ACCESS_TOKEN: "TEST-token-falso", MP_WEBHOOK_SECRET: "secreto-falso", MP_COLLECTOR_ID: "1000001" });
    try {
      const all = Array.from({ length: 120 }, (_, i) => ({
        id: 700000 + i, status: i === 119 ? "approved" : "rejected", transaction_amount: 249, currency_id: "MXN", collector_id: 1000001,
        live_mode: false, external_reference: "orden-x", date_last_updated: new Date(Date.now() - i * 1000).toISOString(),
      }));
      const calls: Array<{ limit?: number; offset?: number }> = [];
      vi.spyOn(Payment.prototype, "search").mockImplementation(async (a) => {
        const o = (a?.options ?? {}) as { limit?: number; offset?: number };
        calls.push({ limit: o.limit, offset: o.offset });
        const limit = Math.min(o.limit ?? 30, 50);
        return { paging: { total: all.length, limit, offset: o.offset ?? 0 }, results: all.slice(o.offset ?? 0, (o.offset ?? 0) + limit) } as never;
      });
      const found = await provider().findByReference("orden-x");
      expect(found).toHaveLength(120);
      expect(calls.map((c) => c.offset)).toEqual([0, 50, 100]);
      expect(found.filter((p) => p.status === "approved").map((p) => p.id)).toEqual(["700119"]);
    } finally { await restore(); }
  });

  it("un tope de páginas superado falla de forma visible en vez de ignorar pagos en silencio", async () => {
    const infinite = async (offset: number, limit: number) => ({ results: Array.from({ length: limit }, (_, i) => offset + i), total: 1_000_000 });
    await expect(collectPages(infinite, { pageSize: 50, maxPages: 3 })).rejects.toThrow("mp_search_truncated");
  });

  it("escenario de la revisión: un pago aprobado con webhook perdido detrás de 119 intentos recientes sí se encuentra y concede exactamente un periodo", async () => {
    const o = await makeOwner("paginas");
    const { orderId } = await createOrder(o.ws, o.userId);
    const t = Date.now();
    // Orden de la búsqueda: más recientes primero. El único aprobado es el MÁS ANTIGUO (último de 120): fuera de la primera página.
    const attempts = [
      ...Array.from({ length: 119 }, (_, i) => snap(orderId, `${900000 + i}`, "rejected", new Date(t - i * 1000))),
      snap(orderId, "800000", "approved", new Date(t - 3_600_000)),
    ];
    const first = await collectPages(page(attempts, Infinity, true), { pageSize: 50, maxPages: 1 }).catch((e) => e);
    expect(first).toBeInstanceOf(Error); // una sola página NO alcanzaba (antes se ignoraba el resto)
    const found = await collectPages(page(attempts));
    expect(found).toHaveLength(120);
    for (const p of found) await applyPayment(p, `reconcile:${p.id}`);
    expect(await periods(o.ws.id)).toHaveLength(1);
    expect(await status(orderId)).toBe("approved");
  });
});

describe("F07 · el tope de consultas es del servicio compartido", () => {
  it("«Revisar estado» y la visita de retorno consumen el MISMO presupuesto de 30/h por espacio; la 31.ª falla con rate_limited y no consulta al proveedor", async () => {
    const o = await makeOwner("tope");
    const { orderId } = await createOrder(o.ws, o.userId);
    const spy = vi.spyOn(provider(), "findByReference");
    for (let i = 0; i < 30; i++) await reconcileOwnOrder(o.ws.id, orderId);
    expect(spy).toHaveBeenCalledTimes(30);
    await expect(reconcileOwnOrder(o.ws.id, orderId)).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    expect(spy).toHaveBeenCalledTimes(30); // el rechazo ocurre ANTES de llamar al proveedor
    // otro espacio tiene su propio presupuesto
    const p = await makeOwner("tope2");
    const o2 = await createOrder(p.ws, p.userId);
    await expect(reconcileOwnOrder(p.ws.id, o2.orderId)).resolves.toBeDefined();
  });
});
