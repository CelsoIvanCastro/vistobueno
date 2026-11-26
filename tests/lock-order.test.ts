import { afterAll, afterEach, describe, expect, it } from "vitest";
import { PLAN } from "@/lib/limits";
import { createOrder, handlePaymentNotification } from "@/server/billing";
import { closePool } from "@/server/db";
import { createPiece } from "@/server/pieces";
import { createProject } from "@/server/projects";
import { admin, makeOwner, sql, waitBlocked } from "./helpers";

afterAll(closePool);

// Retiene un bloqueo en una conexión aparte; permite fijar el orden en que dos operaciones hacen cola.
const open: Array<() => Promise<void>> = [];
afterEach(async () => { for (const f of open.splice(0)) await f().catch(() => {}); });
async function hold(statement: string, params: unknown[]) {
  const c = admin();
  await c.connect();
  await c.query("begin");
  await c.query(statement, params);
  let done = false;
  open.push(async () => { if (!done) { done = true; await c.query("rollback"); await c.end(); } });
  return { commit: async () => { done = true; await c.query("commit"); await c.end(); } };
}
const dev = (orderId: string, status: string) =>
  sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id, date_last_updated) values ($1,$2,$3,'MXN','1000001',now()) returning id", [orderId, status, PLAN.priceCents]).then((r) => String(r[0].id));

describe("R4 · devolución vs alta de pieza: el periodo se bloquea siempre después del espacio", () => {
  it("la devolución y la creación de una pieza (cuota sobre el periodo pagado) en cola sobre el mismo espacio terminan sin interbloqueo", async () => {
    const o = await makeOwner("devolucion");
    const { orderId } = await createOrder(o.ws, o.userId);
    const payId = await dev(orderId, "approved");
    await handlePaymentNotification(payId, "1"); // periodo pagado vigente: la cuota de piezas cuenta sobre ese periodo
    const project = await createProject(o.ws, "Cliente");

    // El espacio está ocupado: las dos operaciones hacen cola en este orden (la pieza primero, la devolución después).
    const lock = await hold("select id from workspaces where id = $1 for update", [o.ws.id]);
    const piece = createPiece(o.ws, project, { title: "Pieza", body: "Texto", alt: "" });
    await waitBlocked(1, "%from workspaces%");
    await sql("update dev_provider_payments set status = 'refunded', date_last_updated = now() + interval '1 minute' where id = $1", [payId]);
    const refund = handlePaymentNotification(payId, "2");
    await waitBlocked(2, "%from workspaces%");
    await lock.commit();

    // Con el orden anterior (periodo → espacio en la devolución; espacio → periodo en la pieza) una de las dos moría con 40P01.
    const r = await Promise.allSettled([piece, refund]);
    expect(r.map((x) => (x.status === "rejected" ? String((x.reason as Error).message) : "ok"))).toEqual(["ok", "ok"]);
    expect(await refund).toMatchObject({ outcome: "applied" });
    expect((await sql("select count(*)::int n from pieces where project_id = $1", [project]))[0].n).toBe(1);
    expect((await sql("select count(*)::int n from access_periods where workspace_id = $1 and kind = 'paid' and revoked_at is not null", [o.ws.id]))[0].n).toBe(1);
    expect((await sql("select status from orders where id = $1", [orderId]))[0].status).toBe("refunded");
  });
});
