import type { Metadata } from "next";
import Link from "next/link";
import { Faq } from "@/components/faq";
import { IconArrow } from "@/components/icons";
import { EvidenceComments, EvidenceDecision, EvidenceHistory, SceneDecide, SceneShare, SceneUpload } from "@/components/landing-parts";
import { LimitsList, PriceNote } from "@/components/price";
import { RevealRoot } from "@/components/reveal";
import { ReviewScene } from "@/components/review-scene";
import { ReviewSceneStatic } from "@/components/review-scene-static";
import { PublicShell, btn } from "@/components/ui";
import { PLAN, fmtMoney } from "@/lib/limits";
import { launchState } from "@/server/launch";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const steps = [
  { t: "Publicas una pieza", d: "Imagen y texto. Queda en borrador hasta que la publicas.", Scene: SceneUpload },
  { t: "Compartes el enlace", d: "Uno por proyecto, sin cuenta para tu cliente.", Scene: SceneShare },
  { t: "Recibes comentarios y decisión", d: "Cada cambio tuyo es una versión nueva.", Scene: SceneDecide },
];

// Sin JavaScript se oculta la escena viva y se muestra su versión estática (ver ReviewSceneStatic).
const NOSCRIPT_CSS = "[data-scene-live]{display:none}";

export default function Home() {
  const state = launchState();
  const open = state !== "prelaunch";
  return (
    <PublicShell>
      <RevealRoot />
      {/* ── Hero: tinta, titular grande y el producto como protagonista ── */}
      <section className="on-dark relative overflow-hidden bg-ink text-paper">
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-1/2 w-full max-w-6xl -translate-x-1/2 px-4"><div className="grid-lines h-full w-full" /></div>
        <div className="relative mx-auto grid max-w-6xl gap-12 px-4 pb-16 pt-12 md:grid-cols-[1fr_1.02fr] md:items-center md:gap-10 md:pb-24 md:pt-20">
          <div>
            <h1 className="display">
              Del primer diseño al{" "}
              <span className="whitespace-nowrap text-lime">visto bueno
                <svg aria-hidden viewBox="0 0 40 40" className="tick tick-live ml-1 inline-block h-[.62em] w-[.62em] align-baseline"><path d="M6 21l9 9L35 8" pathLength={1} fill="none" stroke="currentColor" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </span>
            </h1>
            <p className="lede mt-7">Comparte una pieza, recibe comentarios y conserva la aprobación de cada versión en un solo lugar.</p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              {open ? (
                <>
                  <Link className={`${btn("primary")} btn-lg`} href="/registro">Probar gratis</Link>
                  <Link className={`${btn("secondary")} btn-lg`} href="/ejemplo">Ver cómo funciona <IconArrow width={18} height={18} /></Link>
                </>
              ) : (
                <>
                  <Link className={`${btn("primary")} btn-lg`} href="/ejemplo">Recorrer el ejemplo</Link>
                  <Link className={`${btn("secondary")} btn-lg`} href="#como-funciona">Ver cómo funciona</Link>
                </>
              )}
            </div>
            <p className="muted mt-5 max-w-md text-sm">
              {open
                ? `${PLAN.trial.days} días de prueba sin tarjeta, una vez por cuenta. Sin renovación automática.`
                : "Abrimos pronto. El registro y la compra todavía no están disponibles; mientras tanto puedes recorrer un ejemplo con datos ficticios."}
            </p>
          </div>
          <div className="md:justify-self-end">
            <ReviewScene />
            <noscript>
              <style>{NOSCRIPT_CSS}</style>
              <ReviewSceneStatic />
            </noscript>
          </div>
        </div>
      </section>

      {/* ── Producto: cada beneficio con su evidencia ── */}
      <section id="producto" className="mx-auto max-w-6xl scroll-mt-16 px-4 py-24 md:py-32">
        <div data-reveal>
          <h2 className="title-xl max-w-[18ch]">Cada comentario pertenece a una versión.</h2>
          <p className="lede mt-5">Por eso la aprobación sirve: sabes qué se aprobó, quién lo hizo y cuándo, sin mezclar el diseño que se revisó con el que vino después.</p>
        </div>
        <div className="mt-14 grid gap-5 md:grid-cols-12">
          <article data-reveal className="rounded-[var(--radius-panel)] bg-paper-deep p-6 md:col-span-7 md:row-span-2 md:p-9">
            <h3 className="text-2xl">Comentarios junto al diseño</h3>
            <p className="mt-2 max-w-[44ch] text-muted">Tu cliente escribe sobre la versión que está viendo. Tú contestas y marcas lo resuelto, sin perseguir mensajes sueltos.</p>
            <EvidenceComments />
          </article>
          <article data-reveal className="on-dark rounded-[var(--radius-panel)] bg-ink p-6 text-paper md:col-span-5 md:p-8">
            <h3 className="text-2xl">Historial por versión</h3>
            <p className="muted mt-2">Una versión publicada no se modifica: conserva su título, imagen, texto, comentarios y decisión.</p>
            <EvidenceHistory />
          </article>
          <article data-reveal className="rounded-[var(--radius-panel)] border border-line bg-card p-6 md:col-span-5 md:p-8">
            <h3 className="text-2xl">Una decisión que se puede identificar</h3>
            <p className="mt-2 text-muted">Cada aprobación queda ligada a su versión, con el nombre que escribió quien revisa y la fecha.</p>
            <EvidenceDecision />
            <p className="mt-4 text-sm text-muted">Es un registro de la herramienta, no una firma electrónica certificada; el nombre no se verifica.</p>
          </article>
        </div>
      </section>

      {/* ── Cómo funciona: tres escenas ── */}
      <section id="como-funciona" className="scroll-mt-16 border-y border-line bg-paper-deep">
        <div className="mx-auto max-w-6xl px-4 py-24 md:py-28">
          <h2 data-reveal className="title-xl max-w-[20ch]">Tres pasos. Tu cliente no paga ni crea cuenta.</h2>
          <ol className="mt-14 grid gap-12 md:grid-cols-3 md:gap-8">
            {steps.map(({ t, d, Scene }, i) => (
              <li key={t} data-reveal>
                <Scene />
                <div className="mt-5 flex items-start gap-3">
                  <span aria-hidden className="tabular flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink font-display text-sm font-bold text-lime">{i + 1}</span>
                  <div><h3 className="text-xl">{t}</h3><p className="mt-1 text-muted">{d}</p></div>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── Ejemplo navegable ── */}
      <section className="bg-lime text-ink">
        <div data-reveal className="mx-auto flex max-w-6xl flex-col items-start gap-6 px-4 py-14 md:flex-row md:items-center md:justify-between md:py-16">
          <div>
            <h2 className="title-xl max-w-[22ch]">Míralo funcionar antes de registrarte.</h2>
            <p className="mt-3 max-w-xl">Es una demostración con datos ficticios: no usa tu cuenta ni datos de clientes reales.</p>
          </div>
          <Link className={"btn btn-ink btn-lg shrink-0"} href="/ejemplo">Abrir el ejemplo <IconArrow width={18} height={18} /></Link>
        </div>
      </section>

      {/* ── Precio ── */}
      <section id="precio" className="mx-auto max-w-6xl scroll-mt-16 px-4 py-24 md:py-32">
        <h2 data-reveal className="title-xl">Un solo plan. Precio final.</h2>
        <div className="mt-12 grid gap-5 md:grid-cols-[1.05fr_1fr]">
          <div data-reveal className="on-dark rounded-[var(--radius-panel)] bg-ink p-7 text-paper md:p-10">
            <p className="tabular whitespace-nowrap font-display text-[clamp(2rem,10.5vw,2.7rem)] font-bold leading-none tracking-[-0.04em] text-lime sm:text-6xl md:text-7xl">{fmtMoney(PLAN.priceCents)}</p>
            <p className="mt-3 text-xl">por {PLAN.accessDays} días · pago único</p>
            <p className="mt-6 max-w-[44ch] font-medium">No se renueva solo: si quieres seguir, pagas de nuevo. Una compra anticipada conserva el tiempo que ya tenías.</p>
            <div className="muted mt-3 text-sm"><PriceNote /></div>
            <p className="muted mt-3 max-w-[48ch] text-sm">
              {state === "open" && "El pago se hace en Mercado Pago (Checkout Pro); VistoBueno no guarda datos de tarjeta."}
              {state === "test" && "Demostración: no se realizan cobros."}
              {state === "prelaunch" && "La compra se abrirá con el lanzamiento. Todavía no se puede contratar."}
            </p>
            {open && <Link className={`${btn("primary")} btn-lg mt-8`} href="/registro">Probar gratis</Link>}
          </div>
          <div data-reveal className="rounded-[var(--radius-panel)] border border-line bg-card p-7 md:p-9">
            <h3 className="text-xl">Incluye</h3>
            <div className="mt-4 text-[1.02rem]"><LimitsList tier="paid" /></div>
            <h3 className="mt-8 text-xl">Prueba gratuita de {PLAN.trial.days} días</h3>
            <p className="mt-1 text-muted">Sin tarjeta, una vez por cuenta con correo verificado. Incluye {PLAN.trial.projects} proyecto activo, {PLAN.trial.pieces} piezas nuevas y {Math.round(PLAN.trial.bytes / (1024 * 1024))} MB.</p>
            <h3 className="mt-8 text-xl">Cuando vence tu acceso</h3>
            <p className="mt-1 text-muted">No puedes crear ni editar. Durante {PLAN.graceDays} días más conservas lectura y exportación, y puedes renovar o eliminar. Después, el contenido de trabajo puede eliminarse previo aviso.</p>
          </div>
        </div>
      </section>

      <section id="preguntas" className="mx-auto max-w-3xl scroll-mt-16 px-4 pb-24">
        <h2 data-reveal className="title-xl">Preguntas frecuentes</h2>
        <div data-reveal className="mt-8"><Faq limit={6} /></div>
        <p className="mt-6 text-muted">¿Algo más? <Link className="link" href="/ayuda">Todas las preguntas, soporte y contacto</Link>.</p>
      </section>

      {/* ── Cierre: recupera la identidad del hero ── */}
      <section className="on-dark relative overflow-hidden bg-ink text-paper">
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-1/2 w-full max-w-6xl -translate-x-1/2 px-4"><div className="grid-lines h-full w-full" /></div>
        <svg aria-hidden viewBox="0 0 40 40" className="pointer-events-none absolute -bottom-8 -right-8 h-56 w-56 text-lime opacity-90 md:-bottom-10 md:-right-4 md:h-[26rem] md:w-[26rem]"><path d="M6 21l9 9L35 8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <div data-reveal className="relative mx-auto max-w-6xl px-4 pb-52 pt-24 md:py-32">
          <h2 className="display max-w-[14ch]">Empieza con tu próxima pieza.</h2>
          <div className="mt-9 flex flex-wrap items-center gap-3">
            {open ? (
              <>
                <Link className={`${btn("primary")} btn-lg`} href="/registro">Probar gratis</Link>
                <Link className={`${btn("secondary")} btn-lg`} href="/ejemplo">Ver el ejemplo</Link>
              </>
            ) : (
              <Link className={`${btn("primary")} btn-lg`} href="/ejemplo">Recorrer el ejemplo</Link>
            )}
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
