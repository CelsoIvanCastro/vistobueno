import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { env } from "@/server/env";
import { readOutbox } from "@/server/mail";

export const metadata: Metadata = { title: "Bandeja de desarrollo", robots: { index: false } };

// SOLO DESARROLLO: correos que no se enviaron porque no hay proveedor configurado. No existe en producción.
export default async function Outbox() {
  await connection();
  if (!env().devToolsEnabled) notFound();
  const mails = readOutbox();
  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <p role="note" className="rounded-lg border border-warn bg-warn-bg p-3 text-warn">Modo desarrollo: estos correos <strong>no se enviaron a nadie</strong>; se guardaron localmente en <code>.data.nosync/outbox</code>.</p>
      <h1 className="mt-6 text-3xl">Bandeja de desarrollo</h1>
      {mails.length === 0 && <p className="mt-4 text-muted">No hay correos.</p>}
      <ul className="mt-4 space-y-4">
        {mails.map((m, i) => (
          <li key={i} className="card"><p className="text-sm text-muted">{m.at} · Para: {m.to}</p><h2 className="text-lg">{m.subject}</h2>
            <pre className="mt-2 whitespace-pre-wrap break-all text-sm">{m.text.split(/(https?:\/\/\S+)/).map((p, j) => (/^https?:/.test(p) ? <a key={j} className="link" href={p}>{p}</a> : p))}</pre></li>
        ))}
      </ul>
    </main>
  );
}
