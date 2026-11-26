"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { LAST_PHASE, STATUS_LABEL, STEPS, STEP_MS, STORY, sceneState, type DemoStatus, type Phase } from "@/lib/demo-story";
import { IconCheck, IconComment, IconPause, IconPlay, IconReplay } from "./icons";
import { Poster } from "./poster";

// Demostración del hero: una sola historia con datos ficticios (v1 → comentario → v2 → aprobación de la v2).
// · No llama a ninguna ruta del servidor: es estática y vive solo en el navegador.
// · Se reproduce una vez al entrar en pantalla; se pausa si sale de vista o se oculta la pestaña; no hay bucle.
// · Con «reducir movimiento» muestra el estado final y se recorre a mano. Sin JavaScript, el servidor entrega la fase 0
//   (y la página entrega dentro de <noscript> la versión estática ReviewSceneStatic y oculta esta); titular y CTA no dependen de ella.
const QUERY = "(prefers-reduced-motion: reduce)";
const subscribe = (cb: () => void) => { const m = window.matchMedia(QUERY); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); };
const reducedNow = () => window.matchMedia(QUERY).matches;
// «Listo» = hidratado en el navegador: hasta entonces (o sin JavaScript) los pasos son texto y no hay botón de pausa que no haga nada.
const noop = () => () => {};

const CHIP: Record<DemoStatus, string> = {
  in_review: "border-ink bg-card text-ink",
  changes_requested: "border-warn bg-warn-bg text-warn",
  approved: "border-ok bg-ok-bg text-ok",
};
const DOT: Record<DemoStatus, string> = { in_review: "bg-ink", changes_requested: "bg-warn", approved: "bg-ok" };

function Chip({ s }: { s: DemoStatus }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold ${CHIP[s]}`}><span aria-hidden className={`h-1.5 w-1.5 rounded-full ${DOT[s]}`} />{STATUS_LABEL[s]}</span>;
}

function StepTag({ ready, onClick, current, label, children }: { ready: boolean; onClick: () => void; current: boolean; label: string; children: React.ReactNode }) {
  const cls = `group flex min-h-11 w-full flex-col justify-start text-left text-sm transition-colors duration-150 ${current ? "text-paper" : "text-muted-dark hover:text-paper"}`;
  if (!ready) return <div className={cls}>{children}</div>;
  return <button type="button" onClick={onClick} aria-current={current ? "step" : undefined} aria-label={label} className={cls}>{children}</button>;
}

export function ReviewScene() {
  const reduced = useSyncExternalStore(subscribe, reducedNow, () => false);
  const ready = useSyncExternalStore(noop, () => true, () => false);
  const [phase, setPhase] = useState<Phase>(0);
  const [playing, setPlaying] = useState(true);
  const [touched, setTouched] = useState(false);
  const [inView, setInView] = useState(false);
  const [tabVisible, setTabVisible] = useState(true);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.4 });
    if (root.current) io.observe(root.current);
    const onVis = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  const shown: Phase = reduced && !touched ? LAST_PHASE : phase;
  const auto = playing && !reduced && inView && tabVisible && phase < LAST_PHASE;
  useEffect(() => {
    if (!auto) return;
    const t = setTimeout(() => setPhase((p) => Math.min(LAST_PHASE, p + 1) as Phase), STEP_MS[phase]);
    return () => clearTimeout(t);
  }, [auto, phase]);

  const go = (i: Phase) => { setTouched(true); setPlaying(false); setPhase(i); };
  const toggle = () => {
    setTouched(true);
    if (phase === LAST_PHASE) { setPhase(0); setPlaying(true); } else setPlaying((p) => !p);
  };
  const s = sceneState(shown);
  const finished = shown === LAST_PHASE;
  const label = finished ? "Ver de nuevo" : auto || (playing && !inView) ? "Pausar" : "Reanudar";

  return (
    <div ref={root} role="group" aria-label="Demostración con datos ficticios: una pieza pasa de la versión 1 a la 2 y se aprueba" className="w-full max-w-[36rem]" data-scene-live data-phase={shown}>
      <div className="scene-window">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <p className="font-display text-[1.02rem] font-semibold leading-tight">{STORY.project} · {STORY.piece}</p>
          <span className="rounded-full bg-paper-deep px-2.5 py-0.5 text-xs font-semibold text-muted">Ejemplo ficticio</span>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm font-semibold">
          <span className={`vchip inline-flex items-center rounded-lg border px-2.5 py-1 ${s.viewing === 1 ? "border-ink bg-lime" : "border-line text-muted"}`}>v1<span aria-hidden className="mx-1.5">·</span><span className="font-medium">{STATUS_LABEL[s.v1]}</span></span>
          <span data-hidden={s.v2 === null} className={`vchip inline-flex items-center rounded-lg border px-2.5 py-1 ${s.viewing === 2 ? "border-ink bg-lime" : "border-line text-muted"}`}>v2<span aria-hidden className="mx-1.5">·</span><span className="font-medium">{s.v2 ? STATUS_LABEL[s.v2] : STATUS_LABEL.in_review}</span></span>
        </div>

        <div className="grid grid-cols-[8.75rem_1fr] gap-x-4 gap-y-3 p-4 md:grid-cols-[14rem_1fr] md:gap-x-5">
          <div className="relative row-span-2 self-start md:row-span-4">
            <div className="scene-stack overflow-hidden rounded-lg ring-1 ring-black/10">
              <div className="layer" data-on={s.viewing === 1} aria-hidden={s.viewing !== 1}><Poster version={1} className="block w-full" /></div>
              <div className="layer" data-on={s.viewing === 2} aria-hidden={s.viewing !== 2}><Poster version={2} className="block w-full" /></div>
            </div>
            {/* Pin y selección del comentario: adornos de la demostración (el texto del comentario está en el hilo). */}
            <div aria-hidden className="pin pointer-events-none absolute left-[5%] top-[39%] h-[27%] w-[72%] rounded-md border-2 border-dashed border-ink/70 bg-lime/25" data-on={s.pin} />
            <span aria-hidden className="pin pointer-events-none absolute left-[1.5%] top-[34%] flex h-7 w-7 items-center justify-center rounded-full border-2 border-ink bg-lime text-xs font-extrabold text-ink" data-on={s.pin}>1</span>
            <span className="layer-pop absolute bottom-[-.7rem] right-2 inline-flex -rotate-3 items-center gap-1 rounded-lg border-2 border-ok bg-ok-bg px-2 py-1 text-[.7rem] font-extrabold uppercase tracking-wide text-ok shadow-[var(--shadow-soft)] md:right-3 md:gap-1.5 md:px-2.5 md:text-xs" data-on={s.decision !== null} aria-hidden>
              <IconCheck width={14} height={14} strokeWidth={2.6} />Aprobada v2
            </span>
          </div>

          <div className="scene-stack min-w-0 self-start md:col-start-2">
            {([1, 2] as const).map((v) => (
              <div key={v} className="layer" data-on={s.viewing === v} aria-hidden={s.viewing !== v}>
                <p className="text-sm text-muted">Versión {v} · título de esta versión</p>
                <p className="mt-0.5 font-display text-[1.15rem] font-semibold leading-snug md:text-[1.3rem]">{STORY.versions[v].title}</p>
              </div>
            ))}
          </div>

          <div className="scene-stack col-span-2 min-h-[5.6rem] md:col-span-1 md:col-start-2">
            <div className="layer" data-on={shown === 0} aria-hidden={shown !== 0}><p className="text-sm text-muted">Comentarios</p><p className="mt-1">Sin comentarios en esta versión.</p></div>
            <div className="layer" data-on={s.commentOnV1} aria-hidden={!s.commentOnV1}>
              <div className="rounded-xl border border-line bg-card p-3">
                <p className="flex items-center gap-2 text-sm"><span aria-hidden className="flex h-6 w-6 items-center justify-center rounded-full bg-ink text-xs font-bold text-lime">M</span><strong>{STORY.client}</strong><span className="text-muted">· {STORY.clientRole}</span></p>
                <p className="mt-1.5 flex items-start gap-2 text-[1.02rem] leading-snug"><IconComment width={18} height={18} className="mt-0.5 shrink-0" />«{STORY.comment}»</p>
              </div>
            </div>
            <div className="layer" data-on={shown >= 2} aria-hidden={shown < 2}>
              <p className="text-sm text-muted">Comentarios</p>
              <p className="mt-1">Sin comentarios en esta versión.</p>
              <p className="mt-2 flex items-start gap-2 text-sm text-muted"><IconComment width={16} height={16} className="mt-0.5 shrink-0" />En la v1, {STORY.client} pidió cambios: «{STORY.comment}».</p>
            </div>
          </div>

          <div className="scene-stack col-span-2 min-h-[4.6rem] md:col-span-1 md:col-start-2">
            <div className="layer self-end" data-on={!s.decision} aria-hidden={!!s.decision}>
              <p className="text-sm text-muted">Decisión de quien revisa</p>
              <div className="mt-1.5 flex flex-wrap gap-2 text-sm font-semibold">
                <span className="vchip rounded-lg border-[1.5px] border-ink bg-lime px-3 py-1.5" style={{ opacity: shown === 1 ? 0.5 : 1 }}>Aprobar esta versión</span>
                <span className={`vchip rounded-lg border-[1.5px] px-3 py-1.5 ${shown === 1 ? "border-ink bg-ink text-paper" : "border-ink"}`}>Solicitar cambios</span>
              </div>
            </div>
            <div className="layer" data-on={!!s.decision} aria-hidden={!s.decision}>
              <div className="flex items-start gap-3 rounded-xl border border-ok bg-ok-bg p-3 text-ok">
                <span aria-hidden className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ok text-white"><IconCheck width={16} height={16} strokeWidth={2.4} /></span>
                <p className="text-[.98rem] leading-snug"><strong>{STORY.client} aprobó la versión 2.</strong> <span className="block text-sm">«{STORY.versions[2].title}». Registro de la herramienta; datos ficticios.</span></p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ol className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 md:grid-cols-4">
        {STEPS.map((st, i) => {
          const done = i < shown || (i === LAST_PHASE && shown === LAST_PHASE);
          const current = i === shown;
          return (
            <li key={st.short}>
              <StepTag ready={ready} onClick={() => go(i as Phase)} current={current} label={`Paso ${i + 1} de 4: ${st.short}`}>
                <span className="relative block h-[3px] overflow-hidden rounded-full bg-line-dark">
                  <span key={current ? `r${shown}` : `s${i}`} className="step-fill absolute inset-0 bg-lime" data-done={done && !current ? true : i === LAST_PHASE && current}
                    data-running={current && i < LAST_PHASE} style={{ animationDuration: `${STEP_MS[i]}ms`, animationPlayState: auto ? "running" : "paused" }} />
                </span>
                <span className="mt-2 block font-semibold"><span className="tabular text-xs opacity-70">{i + 1}</span> {st.short}</span>
              </StepTag>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex items-start justify-between gap-4">
        <p aria-live={touched ? "polite" : "off"} className="min-h-[3.1rem] max-w-[28rem] text-sm text-muted-dark">{STEPS[shown].note}</p>
        {ready && !reduced && (
          <button type="button" onClick={toggle} className="btn btn-secondary shrink-0 !min-h-10 !px-3 text-sm">
            {finished ? <IconReplay width={16} height={16} /> : label === "Pausar" ? <IconPause width={16} height={16} /> : <IconPlay width={16} height={16} />}{label}
          </button>
        )}
      </div>
    </div>
  );
}
