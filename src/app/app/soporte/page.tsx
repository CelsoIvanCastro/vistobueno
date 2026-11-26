import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { ActionForm, Flash, btn } from "@/components/ui";
import { TEXT, fmtDateTime } from "@/lib/limits";
import { listTickets } from "@/server/account";
import { business } from "@/server/business";
import { requireOwner } from "@/server/session";

export const metadata: Metadata = { title: "Soporte", robots: { index: false } };
const ST = { open: "Abierta", answered: "Respondida", closed: "Cerrada" } as const;

export default async function Soporte({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const { ws, access } = await requireOwner();
  const tickets = await listTickets(ws.id);
  return (
    <AppShell wsName={ws.name} access={access}>
      <Flash err={q.err} />
      {q.ok === "ticket_stored" && q.ref && (
        <p role="status" className="mb-4 rounded-lg border border-ok bg-ok-bg p-3 text-ok">
          Guardamos tu solicitud con la referencia <strong>{q.ref}</strong>. {q.mail === "sent" ? "También avisamos al equipo por correo." : "No se envió ningún correo de aviso (no hay correo configurado o falló el envío); la solicitud queda guardada para su revisión."}
        </p>
      )}
      <h1 className="text-3xl">Soporte</h1>
      <p className="mt-1 text-muted">El soporte es asíncrono. Solo tú ves tus solicitudes. {business().contactEmail ? "" : "Aún no hay un correo de contacto configurado."}</p>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="nuevo" className="card">
          <h2 id="nuevo" className="text-xl">Nueva solicitud</h2>
          <ActionForm action="support.create" back="/app/soporte" className="mt-3 space-y-4">
            <div><label className="label" htmlFor="subject">Asunto</label><input className="field" id="subject" name="subject" required maxLength={TEXT.subject} /></div>
            <div><label className="label" htmlFor="sbody">Cuéntanos qué pasó</label><textarea className="field" id="sbody" name="body" required maxLength={TEXT.ticket} aria-describedby="sbody-h" /><p className="hint" id="sbody-h">No incluyas contraseñas ni datos de tarjeta.</p></div>
            <button className={btn("primary")}>Enviar solicitud</button>
          </ActionForm>
        </section>
        <section aria-labelledby="mis" className="card">
          <h2 id="mis" className="text-xl">Mis solicitudes</h2>
          {tickets.length === 0 ? <p className="mt-2 text-sm text-muted">Aún no has enviado solicitudes.</p> : (
            <ul className="mt-3 divide-y divide-line text-sm">{tickets.map((t) => (
              <li key={t.ref} className="py-2"><strong>{t.ref}</strong> · {t.subject}<br /><span className="text-muted">{ST[t.status as keyof typeof ST]} · {fmtDateTime(t.created_at)}</span></li>
            ))}</ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
