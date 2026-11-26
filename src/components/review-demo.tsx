import { EXAMPLE_TEXT, exampleDataUri } from "@/lib/example-art";

// Demostración HTML/CSS basada en la pantalla real de revisión (versiones, comentario del cliente y decisión).
// Todo es ficticio y se rotula así. Es decorativa para lectores de pantalla: su sentido está en el pie de figura.
export function ReviewDemo() {
  return (
    <figure className="w-full max-w-[34rem] md:ml-auto">
      <div aria-hidden="true" className="relative rounded-2xl bg-card shadow-[var(--shadow-sheet)] ring-1 ring-black/5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <p className="font-display text-[1.05rem] font-semibold leading-tight">Café Brasa · Cartel de temporada</p>
          <span className="rounded-full bg-paper-deep px-2.5 py-0.5 text-xs font-semibold text-muted">Ejemplo ficticio</span>
        </div>
        <div className="flex gap-2 px-4 pt-3 text-sm font-semibold">
          <span className="rounded-lg border border-line px-3 py-1.5 text-muted">Versión 1</span>
          <span className="rounded-lg bg-brand px-3 py-1.5 text-white">Versión 2 · vigente</span>
        </div>
        <div className="grid gap-4 p-4 sm:grid-cols-[11.5rem_1fr]">
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={exampleDataUri(2)} alt="" className="w-full rounded-lg ring-1 ring-black/10" width={800} height={1000} />
            <span className="stamp absolute bottom-3 right-2 inline-flex items-center gap-1.5 rounded-lg border-2 border-ok bg-ok-bg px-2.5 py-1 text-sm font-bold uppercase tracking-wide text-ok shadow-[var(--shadow-soft)]">
              <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M4 10.5l4 4 8-9" /></svg>
              Aprobado
            </span>
          </div>
          <div className="min-w-0 text-[.95rem]">
            <p className="text-sm text-muted">Versión 2</p>
            <p className="mt-1 leading-snug">{EXAMPLE_TEXT[2]}</p>
            <div className="mt-4 rounded-xl bg-paper p-3">
              <p className="text-sm"><strong>Marta</strong> <span className="text-muted">· clienta de ejemplo</span></p>
              <p className="mt-1 leading-snug">Ahora sí se entiende el horario. Aprobado.</p>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="rounded-lg bg-brand px-3 py-1.5 text-sm font-semibold text-white">Aprobar esta versión</span>
              <span className="rounded-lg border border-edge px-3 py-1.5 text-sm font-semibold">Solicitar cambios</span>
            </div>
          </div>
        </div>
        <ol className="space-y-1.5 border-t border-line px-4 py-3 text-sm">
          <li className="flex flex-wrap items-center gap-x-2"><span className="inline-flex items-center gap-1.5 rounded-full border border-warn bg-warn-bg px-2.5 py-0.5 text-xs font-bold text-warn"><span className="h-1.5 w-1.5 rounded-full bg-warn" />Cambios solicitados</span><span className="text-muted">Versión 1 · «Agreguen el horario»</span></li>
          <li className="flex flex-wrap items-center gap-x-2"><span className="inline-flex items-center gap-1.5 rounded-full border border-ok bg-ok-bg px-2.5 py-0.5 text-xs font-bold text-ok"><span className="h-1.5 w-1.5 rounded-full bg-ok" />Aprobado</span><span className="text-muted">Versión 2 · Marta</span></li>
        </ol>
      </div>
      <figcaption className="mt-4 text-sm text-[#e7ecfb] md:text-[#e7ecfb]">
        Ejemplo ficticio de una revisión real: Marta pidió cambios en la versión 1 y aprobó la versión 2. Cada decisión queda ligada a su versión.
      </figcaption>
    </figure>
  );
}
