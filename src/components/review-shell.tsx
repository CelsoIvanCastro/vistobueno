import type { ReactNode } from "react";
import type { RCtx } from "@/server/review";
import { Logo, SkipLink } from "./ui";

export function ReviewShell({ ctx, children }: { ctx: RCtx; children: ReactNode }) {
  return (
    <>
      <SkipLink />
      <header className="on-dark border-b border-line-dark bg-ink text-paper">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-3">
          <Logo href="/review" tone="paper" />
          <p className="text-sm text-muted-dark">Revisión compartida por <strong className="text-paper">{ctx.workspace.name}</strong></p>
        </div>
      </header>
      <main id="contenido" tabIndex={-1} className="mx-auto max-w-4xl px-4 py-8">{children}</main>
      <footer className="mx-auto max-w-4xl px-4 pb-10 text-sm text-muted">
        <p>Estás en una revisión compartida por enlace: no necesitas cuenta. Tu nombre se pide solo para firmar tus comentarios y no se verifica. Una aprobación aquí es un registro de la herramienta, no una firma electrónica certificada.</p>
      </footer>
    </>
  );
}

export function NameForm({ back, pieceId, current }: { back: string; pieceId?: string; current?: string | null }) {
  return (
    <form method="post" action="/review/act/name" className="card space-y-3">
      <input type="hidden" name="return" value={back} />
      {pieceId && <input type="hidden" name="piece_id" value={pieceId} />}
      <div>
        <label className="label" htmlFor="rname">{current ? "Cambiar tu nombre" : "¿Con qué nombre quieres firmar tus comentarios?"}</label>
        <input className="field" id="rname" name="name" required maxLength={60} defaultValue={current ?? ""} autoComplete="name" aria-describedby="rname-h" />
        <p className="hint" id="rname-h">Se mostrará junto a tus comentarios y decisiones. No verificamos tu identidad y no te pedimos cuenta, teléfono ni domicilio.</p>
      </div>
      <button className="btn btn-primary">{current ? "Guardar nombre" : "Continuar"}</button>
    </form>
  );
}
