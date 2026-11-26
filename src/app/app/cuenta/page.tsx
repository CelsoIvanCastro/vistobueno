import type { Metadata } from "next";
import { AppShell, ExpiredBanner } from "@/components/app-shell";
import { ChangePasswordForm } from "@/components/auth-forms";
import { LimitsList, PriceNote } from "@/components/price";
import { ActionForm, Flash, Meter, btn } from "@/components/ui";
import { PLAN, addDays, fmtBytes, fmtDate, fmtDateTime, fmtMoney } from "@/lib/limits";
import { business, paymentsEnabled } from "@/server/business";
import { isOrderConsultable, listOrders, reconcileOwnOrder } from "@/server/billing";
import { now } from "@/server/clock";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { requireOwner } from "@/server/session";
import { isUuid } from "@/server/validate";
import { loadAccess, loadUsage } from "@/server/workspace";

export const metadata: Metadata = { title: "Cuenta y pagos", robots: { index: false } };
const ORDER = { pending: "Abierta (sin pago aprobado)", approved: "Aprobado", rejected: "Rechazado", cancelled: "Cancelada", refunded: "Devuelto", charged_back: "Contracargo", expired: "Cerrada sin pago" } as const;
const REFUND = { requested: "Solicitada", under_review: "En revisión", approved: "Aprobada", rejected: "Rechazada", refunded: "Reembolsada" } as const;

export default async function Cuenta({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const o = await requireOwner();
  const { ws, user } = o;
  // Al volver del pago, la visita solo dispara una consulta al proveedor; el acceso lo decide esa consulta, no el parámetro.
  let reconcileNote = "";
  if (isUuid(q.orden)) {
    // Mismo servicio y mismo tope que el botón «Revisar estado» (reconcileOwnOrder): la URL de retorno no los elude.
    try { await reconcileOwnOrder(ws.id, q.orden); reconcileNote = "Consultamos el estado de tu pago con el proveedor."; } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "rate_limited") reconcileNote = "Hiciste muchas consultas seguidas; espera un rato e inténtalo otra vez.";
      else if (code !== "reconcile_not_applicable") reconcileNote = "No pudimos consultar el pago todavía; puedes reintentar con «Revisar estado».";
    }
  }
  const access = await loadAccess(ws.id);
  const [usage, orders, files] = await Promise.all([
    loadUsage(ws, access), listOrders(ws.id),
    db.q<{ id: string; mime: string; bytes: number; title: string; version_no: number }>(
      `select o.id, o.mime, o.bytes, p.title, v.version_no from storage_objects o
         join piece_versions v on v.image_object_id = o.id join pieces p on p.id = v.piece_id
        where o.workspace_id = $1 and o.status = 'ready' order by p.created_at desc, v.version_no desc limit 200`, [ws.id]),
  ]);
  const b = business();
  const newEnd = addDays(access.accessEndsAt && access.accessEndsAt > now() ? access.accessEndsAt : now(), PLAN.accessDays);
  const dev = env().paymentsProvider === "dev";
  const mpTest = !dev && !env().prod; // proveedor real en configuración de prueba: sin cobros reales

  return (
    <AppShell wsName={ws.name} access={access}>
      <ExpiredBanner a={access} />
      <Flash ok={q.ok} err={q.err} />
      {reconcileNote && <p role="status" className="mb-4 rounded-lg border border-line bg-white p-3">{reconcileNote}</p>}
      <h1 className="text-3xl">Cuenta y pagos</h1>
      <p className="mt-1 text-muted">Sesión iniciada como {user.email}</p>

      <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <section aria-labelledby="plan" className="card space-y-4">
          <h2 id="plan" className="text-xl">Plan y vigencia</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Estado</dt><dd className="font-semibold">{access.tier === "paid" ? "Plan pagado activo" : access.tier === "trial" ? "Prueba gratuita" : "Vencido (solo lectura y exportación)"}</dd>
            {access.trialEndsAt && <><dt className="text-muted">La prueba termina</dt><dd>{fmtDateTime(access.trialEndsAt)}</dd></>}
            {access.paidEndsAt && <><dt className="text-muted">El plan pagado termina</dt><dd>{fmtDateTime(access.paidEndsAt)}</dd></>}
            {access.graceEndsAt && <><dt className="text-muted">Lectura y exportación hasta</dt><dd>{fmtDateTime(access.graceEndsAt)}</dd></>}
          </dl>
          {usage.limits && (
            <div className="space-y-3">
              <Meter label="Proyectos activos" used={usage.activeProjects} max={usage.limits.projects} />
              <Meter label={access.tier === "paid" ? "Piezas nuevas del periodo" : "Piezas nuevas de la prueba"} used={usage.piecesUsed} max={usage.limits.pieces} />
              <Meter label="Almacenamiento" used={usage.storageBytes} max={usage.limits.bytes} format={fmtBytes} />
              <p className="text-sm text-muted">Hasta {PLAN.paid.versions} versiones por pieza. Las fechas están en hora del centro de México.</p>
            </div>
          )}
          <p className="text-sm text-muted">Archivar libera proyectos activos, no almacenamiento. Borrar piezas no devuelve el cupo de piezas nuevas. Solo borrar archivos libera bytes.</p>
        </section>

        <section aria-labelledby="renovar" className="card space-y-3">
          <h2 id="renovar" className="text-xl">Renovar {PLAN.accessDays} días</h2>
          <p className="text-3xl font-bold">{fmtMoney(PLAN.priceCents)}</p>
          <p className="font-medium">Pago único. No se renueva automáticamente ni autorizas cargos recurrentes.</p>
          <PriceNote />
          <LimitsList tier="paid" />
          <p className="text-sm">Con este pago tu acceso llegaría hasta el <strong>{fmtDate(newEnd)}</strong>. Se conserva el tiempo que ya tienes (prueba o pagos anteriores).</p>
          <p className="text-sm text-muted">Pagas en la página de Mercado Pago; no recibimos ni guardamos datos de tarjeta. El acceso se activa cuando el servidor confirma el pago, no al volver a esta página. {dev && <strong>Modo desarrollo: el pago usa un simulador local, no Mercado Pago.</strong>}{mpTest && <strong>Entorno de pruebas: el pago usa la configuración de prueba de Mercado Pago; no se cobra dinero real.</strong>}</p>
          {paymentsEnabled() ? (
            <ActionForm action="billing.checkout" back="/app/cuenta"><button className={btn("primary")}>Renovar 30 días por {fmtMoney(PLAN.priceCents)}</button></ActionForm>
          ) : (
            <p role="note" className="rounded-lg bg-warn-bg p-3 text-sm text-warn">El cobro todavía no está disponible{b.complete ? "" : ": faltan datos del responsable y la configuración del proveedor de pagos"}.</p>
          )}
        </section>

        <section aria-labelledby="pagos" className="card lg:col-span-2">
          <h2 id="pagos" className="text-xl">Pagos</h2>
          {orders.length === 0 ? <p className="mt-2 text-sm text-muted">Todavía no tienes pagos.</p> : (
            <div className="mt-3 overflow-x-auto" role="region" aria-labelledby="pagos" tabIndex={0}>
              <table className="w-full min-w-[34rem] text-left text-sm">
                <caption className="sr-only">Pagos y solicitudes de reembolso</caption>
                <thead><tr className="border-b border-line"><th className="py-2 pr-3">Fecha</th><th className="pr-3">Importe</th><th className="pr-3">Estado</th><th className="pr-3">Origen</th><th>Acciones</th></tr></thead>
                <tbody>
                  {orders.map((r) => (
                    <tr key={r.id} className="border-b border-line align-top">
                      <td className="py-2 pr-3">{fmtDateTime(r.created_at)}</td>
                      <td className="pr-3">{fmtMoney(r.amount_cents, r.currency)}</td>
                      <td className="pr-3"><span className="font-semibold">{ORDER[r.status as keyof typeof ORDER] ?? r.status}</span>
                        {r.status === "pending" && <span className="block text-muted">Admite pagos hasta el {fmtDate(r.closes_at)}.{r.failed_attempts > 0 && ` Hubo ${r.failed_attempts} intento(s) rechazado(s); la orden sigue abierta.`}</span>}
                        {r.status === "expired" && <span className="block text-muted">Si pagaste y no ves tu acceso, usa «Revisar estado».</span>}</td>
                      <td className="pr-3">{r.environment === "test" ? "Prueba" : "Real"} · {r.provider === "dev" ? "simulador local" : r.provider === "mercadopago" ? "Mercado Pago" : "procedencia desconocida"}</td>
                      <td className="space-y-2 py-2">
                        {isOrderConsultable(r.status) && <ActionForm action="billing.reconcile" back="/app/cuenta"><input type="hidden" name="order_id" value={r.id} /><button className={btn("secondary")}>Revisar estado del pago</button></ActionForm>}
                        {r.status === "approved" && !r.refund_status && (
                          <details><summary className="cursor-pointer text-ink underline">Solicitar reembolso</summary>
                            <ActionForm action="billing.refund" back="/app/cuenta" className="mt-2 space-y-2">
                              <input type="hidden" name="order_id" value={r.id} />
                              <label className="label" htmlFor={`rf-${r.id}`}>Motivo</label><textarea className="field" id={`rf-${r.id}`} name="reason" required maxLength={2000} />
                              <p className="hint">Solo registra tu solicitud; no devuelve dinero por sí sola. Ver la <a className="link" href="/legal/reembolsos">política de reembolsos</a>.</p>
                              <button className={btn("secondary")}>Enviar solicitud</button>
                            </ActionForm></details>
                        )}
                        {r.refund_status && <p>Reembolso {r.refund_ref}: <strong>{REFUND[r.refund_status as keyof typeof REFUND] ?? r.refund_status}</strong></p>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-sm text-muted">Estos registros son un comprobante interno y no constituyen una factura (CFDI).</p>
        </section>

        <section aria-labelledby="espacio" className="card space-y-3">
          <h2 id="espacio" className="text-xl">Tu espacio</h2>
          {access.writable ? (
            <ActionForm action="workspace.rename" back="/app/cuenta" className="flex flex-wrap items-end gap-2">
              <div className="min-w-48 flex-1"><label className="label" htmlFor="wsname">Nombre del espacio</label><input className="field" id="wsname" name="name" defaultValue={ws.name} required maxLength={80} aria-describedby="wsname-h" /><p className="hint" id="wsname-h">Es el nombre que ve tu cliente al revisar.</p></div>
              <button className={btn("secondary")}>Guardar</button>
            </ActionForm>
          ) : <p className="text-sm text-muted">Renueva para cambiar el nombre.</p>}
        </section>

        <section aria-labelledby="pass" className="card space-y-3">
          <h2 id="pass" className="text-xl">Cambiar contraseña</h2>
          <ChangePasswordForm />
        </section>

        <section aria-labelledby="export" className="card space-y-3">
          <h2 id="export" className="text-xl">Exportar mis datos</h2>
          <p className="text-sm text-muted">Metadatos, textos, versiones, comentarios y decisiones en JSON. Los archivos se descargan uno por uno. Disponible también con el acceso vencido.</p>
          <a className={btn("secondary")} href="/api/export" download>Descargar exportación (JSON)</a>
          {files.length > 0 && (
            <details><summary className="cursor-pointer text-ink underline">Archivos ({files.length})</summary>
              <ul className="mt-2 space-y-1 text-sm">{files.map((f) => <li key={f.id}><a className="link" href={`/api/files/${f.id}?download=1`}>{f.title} · v{f.version_no}</a> <span className="text-muted">({fmtBytes(f.bytes)})</span></li>)}</ul></details>
          )}
        </section>

        <section aria-labelledby="eliminar" className="card space-y-3 border-danger">
          <h2 id="eliminar" className="text-xl text-danger">Eliminar mi cuenta</h2>
          <details>
            <summary className="cursor-pointer font-semibold">Ver qué se elimina y continuar</summary>
            <p className="mt-2 text-sm">Se cerrarán todas tus sesiones y se revocarán tus enlaces. Se eliminarán tu espacio, proyectos, piezas, versiones, comentarios, decisiones, archivos y solicitudes de soporte. Se conservarán únicamente los registros de pago, sin vínculo con tu contenido, por obligaciones contables; plazo pendiente de definir por el responsable. Puede haber copias de respaldo del proveedor por un tiempo limitado. <strong>No se puede deshacer.</strong> Considera exportar tus datos primero.</p>
            <ActionForm action="account.delete" back="/app/cuenta" className="mt-3 space-y-3">
              <div><label className="label" htmlFor="del-pass">Tu contraseña</label><input className="field" id="del-pass" name="password" type="password" autoComplete="current-password" required /></div>
              <div><label className="label" htmlFor="del-conf">Escribe ELIMINAR para confirmar</label><input className="field" id="del-conf" name="confirm" required autoComplete="off" /></div>
              <button className={btn("danger")}>Eliminar mi cuenta definitivamente</button>
            </ActionForm>
          </details>
        </section>
      </div>
    </AppShell>
  );
}
