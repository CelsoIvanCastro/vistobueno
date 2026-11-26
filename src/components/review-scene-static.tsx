import { STATUS_LABEL, STEPS, STORY, sceneState } from "@/lib/demo-story";
import { IconCheck, IconComment } from "./icons";
import { Poster } from "./poster";

// Versión ESTÁTICA y accesible de la escena para quien no ejecuta JavaScript (se entrega dentro de <noscript>; con JavaScript
// no se renderiza). Muestra UN solo estado coherente —el final: v2 aprobada con su título y la decisión de Marta— sin capas
// ocultas ni contradictorias para tecnología asistiva, y la historia completa como lista de pasos en texto.
export function ReviewSceneStatic() {
  const s = sceneState(3);
  const approved = s.decision!;
  return (
    <div role="group" aria-label="Demostración con datos ficticios: una pieza pasa de la versión 1 a la 2 y se aprueba" className="w-full max-w-[36rem]">
      <div className="scene-window">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <p className="font-display text-[1.02rem] font-semibold leading-tight">{STORY.project} · {STORY.piece}</p>
          <span className="rounded-full bg-paper-deep px-2.5 py-0.5 text-xs font-semibold text-muted">Ejemplo ficticio</span>
        </div>
        <ul className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm font-semibold">
          <li className="rounded-lg border border-line px-2.5 py-1 text-muted">Versión 1 · {STATUS_LABEL[s.v1]}</li>
          <li aria-current="true" className="rounded-lg border border-ink bg-lime px-2.5 py-1">Versión 2 (vigente) · {STATUS_LABEL[s.v2!]}</li>
        </ul>
        <div className="grid grid-cols-[8.75rem_1fr] gap-x-4 gap-y-3 p-4 md:grid-cols-[14rem_1fr] md:gap-x-5">
          <div className="relative row-span-2 self-start md:row-span-4">
            <div className="overflow-hidden rounded-lg ring-1 ring-black/10"><Poster version={s.viewing} className="block w-full" /></div>
          </div>
          <div className="min-w-0 self-start md:col-start-2">
            <p className="text-sm text-muted">Versión {s.viewing} · título de esta versión</p>
            <p className="mt-0.5 font-display text-[1.15rem] font-semibold leading-snug md:text-[1.3rem]">{STORY.versions[s.viewing].title}</p>
          </div>
          <div className="col-span-2 md:col-span-1 md:col-start-2">
            <p className="text-sm text-muted">Comentarios</p>
            <p className="mt-1">Sin comentarios en esta versión.</p>
            <p className="mt-2 flex items-start gap-2 text-sm text-muted"><IconComment width={16} height={16} className="mt-0.5 shrink-0" />En la v{s.history!.version}, {s.history!.by} pidió cambios: «{s.history!.text}».</p>
          </div>
          <div className="col-span-2 md:col-span-1 md:col-start-2">
            <div className="flex items-start gap-3 rounded-xl border border-ok bg-ok-bg p-3 text-ok">
              <span aria-hidden className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ok text-white"><IconCheck width={16} height={16} strokeWidth={2.4} /></span>
              <p className="text-[.98rem] leading-snug"><strong>{approved.by} aprobó la versión {approved.version}.</strong> <span className="block text-sm">«{approved.title}». Registro de la herramienta; datos ficticios.</span></p>
            </div>
          </div>
        </div>
      </div>
      <ol className="mt-4 space-y-2 text-sm text-muted-dark">
        {STEPS.map((st, i) => <li key={st.short}><span className="tabular opacity-70">{i + 1}.</span> <strong className="text-paper">{st.short}.</strong> {st.note}</li>)}
      </ol>
    </div>
  );
}
