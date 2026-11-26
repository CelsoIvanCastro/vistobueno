import type { Metadata } from "next";
import Link from "next/link";
import { Faq } from "@/components/faq";
import { PublicShell } from "@/components/ui";
import { business } from "@/server/business";

export const metadata: Metadata = { title: "Preguntas frecuentes y soporte" };

export default function Ayuda() {
  const b = business();
  return (
    <PublicShell>
      <div className="mx-auto max-w-3xl px-4 py-14">
        <h1 className="text-4xl">Preguntas frecuentes y soporte</h1>
        <div className="mt-8"><Faq /></div>
        <h2 className="mt-12 text-2xl">Soporte</h2>
        <p className="mt-2 text-muted">El soporte es asíncrono. Con tu cuenta, escribe desde <Link className="link" href="/app/soporte">Soporte</Link>: guardamos tu solicitud con una referencia y su estado, que solo tú puedes ver.</p>
        {b.contactEmail && <p className="mt-2 text-muted">Contacto general: <a className="link" href={`mailto:${b.contactEmail}`}>{b.contactEmail}</a></p>}
      </div>
    </PublicShell>
  );
}
