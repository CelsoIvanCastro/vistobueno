import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { errorText, OK } from "@/lib/copy";
import { business } from "@/server/business";
import { env } from "@/server/env";
import { signupOpen } from "@/server/launch";

export const btn = (kind: "primary" | "secondary" | "danger" | "quiet" = "primary") => `btn btn-${kind}`;

export function Logo({ href = "/", tone = "ink" }: { href?: string; tone?: "ink" | "paper" }) {
  const dark = tone === "paper"; // «paper» = texto claro sobre fondo oscuro
  return (
    <Link href={href} className={`inline-flex items-center gap-2.5 no-underline ${dark ? "text-paper" : "text-ink"}`} aria-label="VistoBueno, inicio">
      {/* Marca: un sello con la palomita (el «visto bueno») que se sale del cuadro. Lima sobre oscuro, tinta sobre claro. */}
      <svg aria-hidden viewBox="0 0 32 32" width="32" height="32" className="shrink-0">
        <rect x="1" y="3" width="26" height="26" rx="8" fill={dark ? "var(--color-lime)" : "var(--color-ink)"} />
        <path d="M8 17.2l5.2 5.2L29.5 5.6" fill="none" stroke={dark ? "var(--color-ink)" : "var(--color-lime)"} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="font-display text-[1.28rem] font-bold tracking-[-0.03em]">VistoBueno</span>
    </Link>
  );
}

export function SkipLink() {
  return <a href="#contenido" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:border-2 focus:border-ink focus:bg-lime focus:px-4 focus:py-2 focus:font-semibold focus:text-ink focus:shadow-lg">Saltar al contenido</a>;
}

// Entorno de pruebas desplegado (no localhost): se dice a la vista, en todas las páginas, que no es el servicio real.
export function TestBanner() {
  const e = env();
  if (e.prod || e.devToolsEnabled) return null;
  return (
    <p role="note" className="bg-warn-bg px-4 py-2 text-center text-sm text-warn">
      <strong>Entorno de pruebas.</strong> Datos ficticios; no se realizan cobros reales, no es el servicio real y no se indexa.
    </p>
  );
}

export function SiteHeader() {
  const open = signupOpen();
  const nav = "inline-flex min-h-11 items-center text-sm text-paper sm:text-[.95rem] no-underline hover:underline hover:decoration-lime hover:decoration-2 hover:underline-offset-8";
  return (
    <header className="on-dark sticky top-0 z-30 border-b border-line-dark bg-ink text-paper">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-0 px-4 py-2 md:gap-x-8">
        <Logo tone="paper" />
        <nav aria-label="Principal" className="order-3 flex w-full flex-wrap items-center gap-x-3 sm:gap-x-5 md:order-none md:w-auto md:flex-1 md:justify-end">
          <Link className={nav} href="/#producto">Producto</Link>
          <Link className={nav} href="/#como-funciona">Cómo funciona</Link>
          <Link className={nav} href="/#precio">Precio</Link>
          <Link className={nav} href="/ejemplo">Ejemplo</Link>
        </nav>
        <div className="flex items-center gap-3 md:gap-4">
          {open && <Link className="inline-flex min-h-11 items-center font-semibold text-paper underline decoration-1 underline-offset-4" href="/entrar">Entrar</Link>}
          {open
            ? <Link className={`${btn("primary")} !px-3 sm:!px-[1.15rem]`} href="/registro">Probar gratis</Link>
            : <Link className={btn("primary")} href="/ejemplo">Ver ejemplo</Link>}
        </div>
      </div>
    </header>
  );
}

// Datos del responsable: solo de configuración. Si faltan, se dice así; nunca se inventan.
export async function SiteFooter() {
  await connection(); // dinámico: los datos del responsable se leen en cada petición, no al compilar
  const b = business();
  return (
    <footer className="on-dark border-t border-line-dark bg-ink text-paper">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 text-[.95rem] md:grid-cols-[1.3fr_1fr_1fr]">
        <div>
          <Logo tone="paper" />
          <p className="mt-4 max-w-xs text-muted-dark">Revisión y aprobación de diseños por enlace, con historial por versión. Versión beta; el nombre es provisional.</p>
        </div>
        <nav aria-label="Legal y ayuda">
          <p className="mb-3 font-display text-lg font-semibold">Legal y ayuda</p>
          <ul className="space-y-1.5 text-muted-dark">
            <li><Link className="text-paper underline underline-offset-4 hover:no-underline" href="/ayuda">Preguntas frecuentes y soporte</Link></li>
            <li><Link className="text-paper underline underline-offset-4 hover:no-underline" href="/legal/privacidad">Aviso de privacidad</Link></li>
            <li><Link className="text-paper underline underline-offset-4 hover:no-underline" href="/legal/terminos">Términos del servicio</Link></li>
            <li><Link className="text-paper underline underline-offset-4 hover:no-underline" href="/legal/reembolsos">Política de reembolsos</Link></li>
            <li><Link className="text-paper underline underline-offset-4 hover:no-underline" href="/legal/cookies">Cookies</Link></li>
          </ul>
        </nav>
        <div>
          <p className="mb-3 font-display text-lg font-semibold">Responsable</p>
          {b.complete ? (
            <address className="not-italic text-muted-dark">
              <p className="text-paper">{b.legalName}</p>
              {b.taxId && <p>RFC: {b.taxId}</p>}
              <p>{b.address}</p>
              <p><a className="text-paper underline underline-offset-4 hover:no-underline" href={`mailto:${b.contactEmail}`}>{b.contactEmail}</a></p>
            </address>
          ) : (
            <p className="rounded-lg bg-warn-bg p-3 text-warn">Datos del responsable pendientes de configurar (nombre o razón social, domicilio y correo de contacto).</p>
          )}
        </div>
      </div>
    </footer>
  );
}

export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <>
      <SkipLink />
      <TestBanner />
      <SiteHeader />
      <main id="contenido" tabIndex={-1}>{children}</main>
      <SiteFooter />
    </>
  );
}

// Mensajes de resultado (?ok=... / ?err=...) con rol accesible; no dependen solo del color.
export function Flash({ ok, err }: { ok?: string; err?: string }) {
  if (err) return <p role="alert" className="mb-4 rounded-lg border border-danger bg-danger-bg p-3 text-danger"><strong>No se pudo completar. </strong>{errorText(err)}</p>;
  if (ok && OK[ok]) return <p role="status" className="mb-4 rounded-lg border border-ok bg-ok-bg p-3 text-ok"><strong>Listo. </strong>{OK[ok]}</p>;
  return null;
}

export function Field({ label, name, hint, children }: { label: string; name: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      {children}
      {hint && <p className="hint" id={`${name}-hint`}>{hint}</p>}
    </div>
  );
}

const STATUS = {
  draft: { label: "Borrador", cls: "border-dashed border-edge bg-card text-muted", dot: "bg-edge" },
  in_review: { label: "En revisión", cls: "border-ink bg-card text-ink", dot: "bg-ink" },
  changes_requested: { label: "Cambios solicitados", cls: "border-warn bg-warn-bg text-warn", dot: "bg-warn" },
  approved: { label: "Aprobado", cls: "border-ok bg-ok-bg text-ok", dot: "bg-ok" },
} as const;
export function StatusBadge({ status }: { status: keyof typeof STATUS }) {
  const s = STATUS[status];
  return <span className={`badge ${s.cls}`}><span aria-hidden className={`h-2 w-2 rounded-full ${s.dot}`} />{s.label}</span>;
}

export function Pending({ children }: { children: ReactNode }) {
  return <mark className="rounded bg-warn-bg px-1 text-warn">[Pendiente: {children}]</mark>;
}

export function Meter({ label, used, max, format }: { label: string; used: number; max: number; format?: (n: number) => string }) {
  const f = format ?? String;
  const pct = Math.min(100, Math.round((used / max) * 100));
  return (
    <div>
      <div className="flex justify-between text-sm"><span>{label}</span><span className="font-semibold">{f(used)} de {f(max)}</span></div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={used}>
        <div className={`h-full ${pct >= 90 ? "bg-warn" : "bg-ink"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// Formulario nativo hacia el despachador de acciones: sin JavaScript, con teclado y móvil por defecto.
export function ActionForm({ action, back, children, multipart, className }: { action: string; back: string; children: ReactNode; multipart?: boolean; className?: string }) {
  return (
    <form method="post" action={`/api/act/${action}`} encType={multipart ? "multipart/form-data" : undefined} className={className}>
      <input type="hidden" name="return" value={back} />
      {children}
    </form>
  );
}
