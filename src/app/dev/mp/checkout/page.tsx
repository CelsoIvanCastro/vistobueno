import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PLAN, fmtMoney } from "@/lib/limits";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { requireOwner } from "@/server/session";
import { isUuid } from "@/server/validate";

export const metadata: Metadata = { title: "Simulador de pago (desarrollo)", robots: { index: false } };

// SOLO DESARROLLO. No es Mercado Pago: simula la página de pago y envía un webhook FIRMADO a este servidor,
// que lo valida con la firma real y consulta el pago. Un resultado aquí NO prueba la integración con Mercado Pago.
function Btn({ order, outcome, label, payment }: { order: string; outcome: string; label: string; payment?: string }) {
  return (
    <form method="post" action="/api/dev/pay" className="inline">
      <input type="hidden" name="order" value={order} /><input type="hidden" name="outcome" value={outcome} />{payment && <input type="hidden" name="payment" value={payment} />}
      <button className="btn btn-secondary">{label}</button>
    </form>
  );
}

export default async function DevCheckout({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  if (!env().devToolsEnabled || env().paymentsProvider !== "dev") notFound();
  const q = await searchParams;
  const { ws } = await requireOwner();
  if (!isUuid(q.order)) notFound();
  const order = await db.one<{ id: string; amount_cents: number; status: string }>("select id, amount_cents, status from orders where id = $1 and workspace_id = $2", [q.order, ws.id]);
  if (!order) notFound();
  const payments = await db.q<{ id: string; status: string }>("select id, status from dev_provider_payments where order_id = $1 order by id", [order.id]);
  return (
    <main className="mx-auto max-w-xl px-4 py-12">
      <p role="note" className="rounded-lg border-2 border-warn bg-warn-bg p-4 font-semibold text-warn">SIMULADOR LOCAL DE PAGO. No es Mercado Pago y no se cobra nada.</p>
      <h1 className="mt-6 text-3xl">Pagar {fmtMoney(order.amount_cents)}</h1>
      <p className="mt-2 text-muted">Acceso por {PLAN.accessDays} días, pago único. Orden {order.id.slice(0, 8)} · estado actual: {order.status}.</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Btn order={order.id} outcome="approved" label="Simular pago aprobado" /><Btn order={order.id} outcome="pending" label="Simular pago pendiente" /><Btn order={order.id} outcome="rejected" label="Simular pago rechazado" />
      </div>
      {payments.length > 0 && (
        <section className="mt-8"><h2 className="text-xl">Pagos simulados de esta orden</h2>
          <ul className="mt-2 space-y-3">{payments.map((p) => (
            <li key={p.id} className="card"><p>Pago #{p.id} · {p.status}</p>
              <div className="mt-2 flex flex-wrap gap-2"><Btn order={order.id} outcome="approved" label="Marcar aprobado" payment={p.id} /><Btn order={order.id} outcome="refunded" label="Simular devolución" payment={p.id} /><Btn order={order.id} outcome="charged_back" label="Simular contracargo" payment={p.id} /></div></li>
          ))}</ul></section>
      )}
      <p className="mt-8"><a className="link" href="/app/cuenta">Volver a mi cuenta</a></p>
    </main>
  );
}
