import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { NameForm, ReviewShell } from "@/components/review-shell";
import { Flash, StatusBadge, btn } from "@/components/ui";
import { TEXT, fmtDateTime } from "@/lib/limits";
import { publicVersionTitle } from "@/lib/titles";
import { DomainError } from "@/server/errors";
import { newSubmissionId, reviewerContext, reviewerPiece } from "@/server/review";
import { isUuid } from "@/server/validate";

export const metadata: Metadata = { title: "Revisar pieza", robots: { index: false, follow: false } };

export default async function ReviewPiece({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const q = await searchParams;
  const ctx = await reviewerContext((await cookies()).get("vb_rv")?.value);
  if (!ctx) redirect("/enlace-no-disponible");
  if (!isUuid(id)) notFound();
  let data;
  try { data = await reviewerPiece(ctx, id); } catch (e) { if (e instanceof DomainError) notFound(); throw e; }
  const { piece, versions, comments, decisions } = data;
  const current = versions[0];
  const sel = versions.find((v) => String(v.version_no) === q.v) ?? current;
  const isCurrent = sel.id === current.id;
  // Encabezado, imagen (alt), cuerpo, comentarios y decisiones: todos de la MISMA versión elegida (nunca el título vigente con una versión antigua).
  const selTitle = publicVersionTitle(sel);
  const back = `/review/piezas/${id}${isCurrent ? "" : `?v=${sel.version_no}`}`;
  const vc = comments.filter((c) => c.version_id === sel.id);
  const vd = decisions.filter((d) => d.version_id === sel.id);
  const latest = vd[vd.length - 1];
  const status = !latest ? "in_review" : latest.decision === "approved" ? "approved" : "changes_requested";
  const canAct = ctx.canWrite && isCurrent;

  return (
    <ReviewShell ctx={ctx}>
      <Flash ok={q.ok} err={q.err} />
      <p className="text-sm"><Link className="link" href="/review">← {ctx.project.name}</Link></p>
      <div className="mt-2 flex flex-wrap items-center gap-3"><h1 className="text-3xl">{selTitle}</h1><StatusBadge status={isCurrent ? (piece.status as "in_review") : status} /></div>

      <nav aria-label="Versiones publicadas" className="mt-4 flex flex-wrap gap-2">
        {versions.map((v) => (
          <Link key={v.id} href={`/review/piezas/${id}${v.id === current.id ? "" : `?v=${v.version_no}`}`} aria-current={v.id === sel.id ? "page" : undefined}
            className={`btn ${v.id === sel.id ? "btn-primary" : "btn-secondary"}`}>Versión {v.version_no}{v.id === current.id ? " (vigente)" : ""}</Link>
        ))}
      </nav>

      {!isCurrent && <p role="note" className="mt-4 rounded-lg border border-warn bg-warn-bg p-3 text-warn">Estás viendo la versión {sel.version_no}, que ya no es la vigente. Para comentar o decidir abre la <Link className="link" href={`/review/piezas/${id}`}>versión vigente ({current.version_no})</Link>.</p>}
      {!ctx.canWrite && <p role="note" className="mt-4 rounded-lg border border-warn bg-warn-bg p-3 text-warn">Esta revisión está cerrada para nuevos comentarios y decisiones.</p>}

      {canAct && ctx.displayName && <p className="mt-4 md:hidden"><a className="link" href="#accion">Comentar o decidir ↓</a></p>}

      <div className="mt-6 grid gap-6 md:grid-cols-[minmax(0,27rem)_1fr] md:items-start">
      <article className="card md:sticky md:top-4" aria-label={`Versión ${sel.version_no}`}>
        <p className="text-sm text-muted">Versión {sel.version_no} · publicada {fmtDateTime(sel.published_at)}</p>
        {sel.image_object_id && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={`/review/file/${sel.image_object_id}`} alt={sel.alt_text || `Imagen de ${selTitle}, versión ${sel.version_no} (sin descripción)`} className="mt-3 max-h-[34rem] w-auto max-w-full rounded-lg border border-line" />
        )}
        {sel.body && <p className="mt-4 whitespace-pre-wrap text-lg">{sel.body}</p>}
      </article>

      <div className="space-y-6">
      <section aria-labelledby="dec">
        <h2 id="dec" className="text-xl">Decisiones sobre esta versión</h2>
        {vd.length === 0 ? <p className="mt-2 text-muted">Todavía nadie ha decidido sobre esta versión.</p> : (
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            {vd.map((d, i) => <li key={d.id}>{d.reviewer_name}: <strong>{d.decision === "approved" ? "Aprobó" : "Solicitó cambios"}</strong> · {fmtDateTime(d.created_at)}{i === vd.length - 1 ? " (decisión vigente)" : ""}</li>)}
          </ol>
        )}
      </section>

      <section aria-labelledby="com">
        <h2 id="com" className="text-xl">Comentarios</h2>
        {vc.length === 0 ? <p className="mt-2 text-muted">Sin comentarios en esta versión.</p> : (
          <ul className="mt-2 space-y-3">
            {vc.filter((c) => !c.parent_id).map((c) => (
              <li key={c.id} className="rounded-lg border border-line bg-card p-3">
                <p className="text-sm"><strong>{c.author_name}</strong> <span className="text-muted">· {fmtDateTime(c.created_at)}</span>{c.resolved_at && <span className="badge ml-2 border-ok bg-ok-bg text-ok">Resuelto</span>}</p>
                <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
                {vc.filter((r) => r.parent_id === c.id).map((r) => <p key={r.id} className="mt-2 border-l border-line pl-3 text-sm"><strong>{r.author_name}</strong> · {fmtDateTime(r.created_at)}<br />{r.body}</p>)}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canAct && !ctx.displayName && <div id="accion" className="scroll-mt-4"><p className="mb-2 font-semibold">Antes de comentar o decidir, escribe tu nombre.</p><NameForm back={back} pieceId={id} /></div>}
      {canAct && ctx.displayName && (
        <div id="accion" className="grid scroll-mt-4 gap-6">
          <form method="post" action="/review/act/comment" className="card space-y-3">
            <input type="hidden" name="piece_id" value={id} /><input type="hidden" name="version_id" value={sel.id} /><input type="hidden" name="submission_id" value={newSubmissionId()} />
            <h2 className="text-lg">Dejar un comentario</h2>
            <div><label className="label" htmlFor="cbody">Tu comentario</label><textarea className="field" id="cbody" name="body" required maxLength={TEXT.comment} /></div>
            <button className={btn("secondary")}>Enviar comentario</button>
          </form>
          <form method="post" action="/review/act/decide" className="card space-y-3">
            <input type="hidden" name="piece_id" value={id} /><input type="hidden" name="version_id" value={sel.id} /><input type="hidden" name="submission_id" value={newSubmissionId()} />
            <h2 className="text-lg">Tu decisión sobre la versión {sel.version_no}</h2>
            <div><label className="label" htmlFor="dcomment">Comentario <span className="font-normal text-muted">(opcional al aprobar; obligatorio para solicitar cambios; se guarda con tu decisión)</span></label><textarea className="field" id="dcomment" name="comment" maxLength={TEXT.comment} /></div>
            <div className="flex flex-wrap gap-2">
              <button className={btn("primary")} name="decision" value="approved">Aprobar esta versión</button>
              <button className={btn("secondary")} name="decision" value="changes_requested">Solicitar cambios</button>
            </div>
            <p className="hint">Se registra con tu nombre ({ctx.displayName}), la fecha y esta versión. No se aprueba nada por solo abrir el enlace.</p>
          </form>
        </div>
      )}
      </div>
      </div>
    </ReviewShell>
  );
}
