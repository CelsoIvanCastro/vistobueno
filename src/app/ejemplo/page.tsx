import type { Metadata } from "next";
import Link from "next/link";
import { IconArrow, IconComment } from "@/components/icons";
import { Poster } from "@/components/poster";
import { PublicShell, StatusBadge, btn } from "@/components/ui";
import { STORY, sceneState, type Version } from "@/lib/demo-story";
import { signupOpen } from "@/server/launch";

export const metadata: Metadata = { title: "Ejemplo de revisión", alternates: { canonical: "/ejemplo" } };

// Ejemplo estático con datos y diseños ficticios (la misma historia de la landing). No toca la base de datos ni cuentas reales
// y sus botones no existen: en una revisión real, quien revisa decide en su propia pantalla.
const COMMENTS: Record<Version, { who: string; role: string; text: string }[]> = {
  1: [{ who: `${STORY.client} (${STORY.clientRole})`, role: "revisora", text: STORY.comment }],
  2: [],
};

export default async function Ejemplo({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  const v: Version = (await searchParams).v === "1" ? 1 : 2;
  const final = sceneState(3);
  const status = v === 1 ? "changes_requested" : "approved";
  return (
    <PublicShell>
      <div className="mx-auto max-w-6xl px-4 py-10 md:py-14">
        <p role="note" className="rounded-xl border border-warn bg-warn-bg p-3 text-warn"><strong>Esto es un ejemplo.</strong> Los diseños, nombres y comentarios son ficticios. No son de ningún cliente real ni se mezclan con ninguna cuenta.</p>
        <h1 className="title-xl mt-8">Así revisa tu cliente: «{STORY.project} · {STORY.piece}»</h1>
        <p className="lede mt-3">Tu cliente abre el enlace, ve solo lo que publicaste, comenta y decide. Esta es su vista.</p>
        <nav aria-label="Versiones" className="mt-7 flex flex-wrap gap-2">
          {([1, 2] as Version[]).map((n) => (
            <Link key={n} href={`/ejemplo?v=${n}`} aria-current={v === n ? "page" : undefined} className={`btn ${v === n ? "btn-primary" : "btn-secondary"}`}>
              Versión {n}{n === 2 ? " (vigente)" : ""}
            </Link>
          ))}
        </nav>
        <div className="mt-7 grid gap-6 md:grid-cols-[minmax(0,24rem)_1fr]">
          <div className="card">
            <Poster version={v} className="block w-full rounded-lg ring-1 ring-black/10" />
          </div>
          <div className="space-y-5">
            <div className="card">
              <div className="flex flex-wrap items-center gap-3"><h2 className="text-xl">Versión {v}</h2><StatusBadge status={status} /></div>
              <p className="mt-3 text-sm text-muted">Título de esta versión</p>
              <p className="font-display text-xl font-semibold leading-snug">{STORY.versions[v].title}</p>
              <p className="mt-2">{STORY.versions[v].body}</p>
              {v === 1 && <p className="mt-3 rounded-lg bg-warn-bg p-3 text-sm text-warn">Esta versión ya no es la vigente: se puede ver, pero una decisión sobre ella no aprueba la versión actual.</p>}
            </div>
            <div className="card">
              <h2 className="text-lg">Comentarios de esta versión</h2>
              {COMMENTS[v].length === 0 ? <p className="mt-3 text-muted">Sin comentarios en esta versión.</p> : (
                <ul className="mt-3 space-y-3">
                  {COMMENTS[v].map((c) => (
                    <li key={c.text} className="rounded-lg bg-paper-deep p-3">
                      <p className="text-sm"><strong>{c.who}</strong> <span className="text-muted">({c.role})</span></p>
                      <p className="mt-1 flex items-start gap-2"><IconComment width={18} height={18} className="mt-1 shrink-0" />«{c.text}»</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card">
              <h2 className="text-lg">Historial de decisiones</h2>
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm">
                <li>{STORY.client} ({STORY.clientRole}) solicitó cambios en la versión 1: «{STORY.comment}».</li>
                <li>El propietario publicó la versión 2: «{STORY.versions[2].title}».</li>
                <li>{final.decision?.by} ({STORY.clientRole}) aprobó la versión {final.decision?.version}.</li>
              </ol>
              <p className="mt-3 text-sm text-muted">La decisión sobre la versión 1 nunca se borra ni se sobrescribe. En una revisión real, tu cliente verá aquí los botones «Aprobar» y «Solicitar cambios» (este exige un comentario). Una aprobación es un registro de la herramienta, no una firma electrónica certificada.</p>
            </div>
          </div>
        </div>
        <div className="mt-10 flex flex-wrap gap-3">
          {signupOpen() && <Link className={`${btn("primary")} btn-lg`} href="/registro">Probar gratis</Link>}
          <Link className={`${btn(signupOpen() ? "secondary" : "primary")} btn-lg`} href="/#como-funciona">Volver a cómo funciona <IconArrow width={18} height={18} /></Link>
        </div>
      </div>
    </PublicShell>
  );
}
