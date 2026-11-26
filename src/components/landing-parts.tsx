import { STORY } from "@/lib/demo-story";
import { IconCheck, IconClock, IconComment, IconLink, IconUpload } from "./icons";
import { Poster } from "./poster";

// Escenas y pruebas visuales estáticas de la landing. Son fragmentos fieles de la interfaz con datos ficticios; no son
// controles: van ocultas a lectores de pantalla y su sentido está en el título y el texto que las acompañan.
const Chip = ({ tone, children }: { tone: "ink" | "warn" | "ok" | "mute"; children: React.ReactNode }) => {
  const c = { ink: "border-ink bg-card text-ink", warn: "border-warn bg-warn-bg text-warn", ok: "border-ok bg-ok-bg text-ok", mute: "border-line bg-paper text-muted" }[tone];
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold ${c}`}>{children}</span>;
};
const Fake = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <div aria-hidden className={`rounded-2xl border border-line bg-card p-4 text-[.95rem] shadow-[var(--shadow-soft)] ${className}`}>{children}</div>
);
const Btn = ({ lime, children }: { lime?: boolean; children: React.ReactNode }) => (
  <span className={`inline-flex min-h-9 items-center rounded-lg border-[1.5px] border-ink px-3 text-sm font-semibold ${lime ? "bg-lime" : ""}`}>{children}</span>
);

// ── Cómo funciona: tres escenas ──
export function SceneUpload() {
  return (
    <Fake>
      <div className="flex items-center gap-3 rounded-lg border border-dashed border-edge bg-paper p-3">
        <IconUpload className="shrink-0" /><span className="min-w-0 flex-1 truncate">cartel-otono.png</span><span className="text-xs text-muted">1.2 MB</span>
      </div>
      <p className="mt-3 text-xs text-muted">Título de esta versión</p>
      <p className="font-display font-semibold">{STORY.piece}</p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><Chip tone="mute">Borrador · nadie lo ve</Chip><Btn lime>Publicar versión 1</Btn></div>
    </Fake>
  );
}
export function SceneShare() {
  return (
    <Fake>
      <p className="text-xs text-muted">Enlace de revisión de este proyecto</p>
      <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-edge bg-paper px-3 py-2"><IconLink className="shrink-0" /><span className="min-w-0 flex-1 truncate font-mono text-[.85rem]">vistobueno…/r/k3J9••••••••</span></div>
      <div className="mt-3 flex flex-wrap gap-2"><Chip tone="ink"><IconClock width={13} height={13} />Vence a los 30 días</Chip><Chip tone="mute">Renovable</Chip><Chip tone="mute">Revocable</Chip></div>
    </Fake>
  );
}
export function SceneDecide() {
  return (
    <Fake>
      <p className="flex items-center gap-2 text-sm"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-ink text-xs font-bold text-lime">M</span><strong>{STORY.client}</strong><span className="text-muted">· {STORY.clientRole}</span></p>
      <p className="mt-2 flex items-start gap-2 leading-snug"><IconComment width={18} height={18} className="mt-0.5 shrink-0" />«{STORY.comment}»</p>
      <div className="mt-3 flex flex-wrap gap-2"><Btn lime>Aprobar esta versión</Btn><Btn>Solicitar cambios</Btn></div>
    </Fake>
  );
}

// ── Producto: evidencia de cada beneficio ──
export function EvidenceComments() {
  return (
    <div aria-hidden className="mt-6 grid items-start gap-5 sm:grid-cols-[minmax(0,15rem)_1fr]">
      <div className="relative">
        <Poster version={1} className="block w-full rounded-lg ring-1 ring-black/10" />
        <div className="absolute left-[5%] top-[39%] h-[27%] w-[72%] rounded-md border-2 border-dashed border-ink/70 bg-lime/25" />
        <span className="absolute left-[1.5%] top-[34%] flex h-7 w-7 items-center justify-center rounded-full border-2 border-ink bg-lime text-xs font-extrabold">1</span>
      </div>
      <div className="space-y-3">
        <div className="rounded-xl border border-line bg-card p-3">
          <p className="text-sm"><strong>{STORY.client}</strong> <span className="text-muted">· {STORY.clientRole}</span></p>
          <p className="mt-1 leading-snug">«{STORY.comment}»</p>
        </div>
        <div className="ml-4 rounded-xl border border-line bg-card p-3">
          <p className="text-sm"><strong>Tú</strong> <span className="text-muted">· propietario</span></p>
          <p className="mt-1 leading-snug">Corregido en la versión 2.</p>
          <p className="mt-2"><Chip tone="ok"><IconCheck width={13} height={13} strokeWidth={2.4} />Resuelto</Chip></p>
        </div>
      </div>
    </div>
  );
}
export function EvidenceHistory() {
  return (
    <ol aria-hidden className="relative mt-6 space-y-5 pl-7 before:absolute before:bottom-2 before:left-[.55rem] before:top-2 before:w-px before:bg-line-dark">
      <li className="relative">
        <span className="absolute -left-7 top-1 h-3 w-3 rounded-full border-2 border-warn bg-ink" />
        <p className="flex flex-wrap items-center gap-2 text-sm"><strong>Versión 1</strong><Chip tone="warn">Cambios solicitados</Chip></p>
        <p className="mt-1 text-muted-dark">«{STORY.versions[1].title}» · {STORY.client}: «{STORY.comment}»</p>
      </li>
      <li className="relative">
        <span className="absolute -left-7 top-1 h-3 w-3 rounded-full border-2 border-ok bg-ink" />
        <p className="flex flex-wrap items-center gap-2 text-sm"><strong>Versión 2</strong><Chip tone="ok"><IconCheck width={13} height={13} strokeWidth={2.4} />Aprobada</Chip></p>
        <p className="mt-1 text-muted-dark">«{STORY.versions[2].title}» · {STORY.client} aprobó esta versión</p>
      </li>
    </ol>
  );
}
export function EvidenceDecision() {
  return (
    <div aria-hidden className="mt-6 flex items-start gap-3 rounded-xl border border-ok bg-ok-bg p-3.5 text-ok">
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ok text-white"><IconCheck width={18} height={18} strokeWidth={2.4} /></span>
      <p className="leading-snug"><strong>{STORY.client} aprobó la versión 2.</strong><span className="mt-0.5 block text-sm">«{STORY.versions[2].title}»</span></p>
    </div>
  );
}
