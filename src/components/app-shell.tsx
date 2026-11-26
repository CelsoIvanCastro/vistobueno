import Link from "next/link";
import type { ReactNode } from "react";
import { fmtDate } from "@/lib/limits";
import type { Access } from "@/server/workspace";
import { SignOutButton } from "./auth-forms";
import { Logo, SkipLink } from "./ui";

export function AccessChip({ a }: { a: Access }) {
  if (a.tier === "paid") return <span className="badge border-ok bg-ok-bg text-ok">Plan activo hasta {fmtDate(a.accessEndsAt!)}</span>;
  if (a.tier === "trial") return <span className="badge border-lime bg-transparent text-lime">Prueba hasta {fmtDate(a.trialEndsAt!)}</span>;
  return <span className="badge border-warn bg-warn-bg text-warn">Vencido · solo lectura hasta {fmtDate(a.graceEndsAt!)}</span>;
}

export function AppShell({ wsName, access, children }: { wsName: string; access: Access; children: ReactNode }) {
  return (
    <>
      <SkipLink />
      <header className="on-dark border-b border-line-dark bg-ink text-paper">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
          <div className="order-1 flex items-center gap-4"><Logo href="/app" tone="paper" /><span className="hidden text-sm text-muted-dark sm:inline">{wsName}</span></div>
          <div className="order-2 md:order-3"><SignOutButton /></div>
          <nav aria-label="Cuenta" className="order-3 flex w-full flex-wrap items-center gap-x-4 gap-y-2 text-sm md:order-2 md:ml-auto md:w-auto">
            <Link className="link" href="/app">Inicio</Link>
            <Link className="link" href="/app/cuenta">Cuenta y pagos</Link>
            <Link className="link" href="/app/soporte">Soporte</Link>
            <AccessChip a={access} />
          </nav>
        </div>
      </header>
      <main id="contenido" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}

export function ExpiredBanner({ a }: { a: Access }) {
  if (a.writable) return null;
  return (
    <div role="alert" className="mb-6 rounded-xl border border-warn bg-warn-bg p-4 text-warn">
      <p><strong>Tu acceso venció.</strong> No puedes crear ni editar, compartir revisiones nuevas ni recibir decisiones de clientes. Hasta el {fmtDate(a.graceEndsAt!)} conservas lectura, exportación, renovación y eliminación.</p>
      <p className="mt-2"><Link className="link" href="/app/cuenta">Renovar 30 días o exportar mis datos</Link></p>
    </div>
  );
}
