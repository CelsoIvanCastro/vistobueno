import type { ReactNode } from "react";
import { LEGAL_VERSION } from "@/lib/limits";
import { business } from "@/server/business";
import { Pending, PublicShell } from "./ui";

export function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <PublicShell>
      <article className="legal mx-auto max-w-3xl px-4 py-14">
        <p role="note" className="mb-6 rounded-xl border border-warn bg-warn-bg p-3 text-sm text-warn">
          <strong>Borrador operativo.</strong> Este texto describe cómo funciona el producto hoy y debe revisarse con asesoría legal para México antes de abrir al público. Versión {LEGAL_VERSION}. Los datos marcados como pendientes los define el responsable.
        </p>
        <h1 className="text-4xl">{title}</h1>
        {children}
      </article>
    </PublicShell>
  );
}

export function Responsible() {
  const b = business();
  return b.complete ? (
    <p>{b.legalName}{b.taxId ? `, RFC ${b.taxId}` : ""}. Domicilio: {b.address}. Contacto: {b.contactEmail}.</p>
  ) : (
    <p><Pending>nombre o razón social, domicilio y correo de contacto del responsable; se configuran en el servidor</Pending></p>
  );
}
