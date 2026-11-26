import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell, ExpiredBanner } from "@/components/app-shell";
import { ActionForm, Flash, StatusBadge, btn } from "@/components/ui";
import { TEXT, UPLOAD, fmtBytes, fmtDateTime } from "@/lib/limits";
import { ownerVersionTitle } from "@/lib/titles";
import { getPieceDetail } from "@/server/pieces";
import { orNotFound, requireOwner } from "@/server/session";
import { isUuid } from "@/server/validate";

export const metadata: Metadata = { title: "Pieza", robots: { index: false } };

export default async function PiecePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const q = await searchParams;
  const { ws, access } = await requireOwner();
  if (!isUuid(id)) notFound();
  const { piece, versions, comments, decisions } = await orNotFound(getPieceDetail(ws.id, id));
  const back = `/app/piezas/${id}`;
  const draft = versions.find((v) => v.state === "draft");
  const published = versions.filter((v) => v.state === "published");
  const base = draft ?? published[0];
  const can = access.writable && !piece.project_archived;
  const vno = new Map(versions.map((v) => [v.id, v.version_no]));

  const history = [
    ...published.map((v) => ({ at: v.published_at!, text: `Publicaste la versión ${v.version_no}.` })),
    ...decisions.map((d) => ({ at: d.created_at, text: `${d.reviewer_name} ${d.decision === "approved" ? "aprobó" : "solicitó cambios en"} la versión ${vno.get(d.version_id)}.` })),
    ...comments.filter((c) => c.author_kind === "reviewer").map((c) => ({ at: c.created_at, text: `${c.author_name} comentó en la versión ${vno.get(c.version_id)}.` })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <AppShell wsName={ws.name} access={access}>
      <ExpiredBanner a={access} />
      <Flash ok={q.ok} err={q.err} />
      <p className="text-sm"><Link className="link" href={`/app/proyectos/${piece.project_id}`}>← {piece.project_name}</Link></p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl">{piece.title}</h1>
        <StatusBadge status={piece.status} />
      </div>
      <p className="mt-2 text-muted">
        {piece.published_no ? `Versión vigente para el cliente: ${piece.published_no}.` : "Aún no hay versión publicada: el cliente no ve nada."}
        {piece.decision_by && ` Última decisión sobre ella: ${piece.decision_by}, ${fmtDateTime(piece.decided_at!)}`}
        {draft && ` Hay un borrador de la versión ${draft.version_no} que nadie ve todavía.`}
      </p>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_24rem]">
        <div className="space-y-8">
          {versions.map((v) => {
            const vc = comments.filter((c) => c.version_id === v.id);
            const vd = decisions.filter((d) => d.version_id === v.id);
            return (
              <section key={v.id} aria-labelledby={`v${v.version_no}`} className="card">
                <h2 id={`v${v.version_no}`} className="text-xl">
                  Versión {v.version_no} <span className="text-base font-normal text-muted">· {v.state === "draft" ? "borrador (privado)" : `publicada ${fmtDateTime(v.published_at!)}`}{v.id === piece.published_version_id ? " · vigente" : ""}</span>
                </h2>
                <p className="mt-1 text-sm"><span className="text-muted">Título de esta versión:</span> <strong>{ownerVersionTitle(v, piece.title)}</strong></p>
                {v.image_object_id && (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={`/api/files/${v.image_object_id}`} alt={v.alt_text || `Imagen de la versión ${v.version_no} de ${ownerVersionTitle(v, piece.title)} (sin descripción)`} className="mt-3 max-h-[28rem] w-auto max-w-full rounded-lg border border-line" />
                )}
                {v.body && <p className="mt-3 whitespace-pre-wrap">{v.body}</p>}
                {v.alt_text && <p className="mt-1 text-sm text-muted">Descripción: {v.alt_text}</p>}

                {vd.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-base">Decisiones sobre esta versión</h3>
                    <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm">
                      {vd.map((d, i) => <li key={d.id}>{d.reviewer_name}: <strong>{d.decision === "approved" ? "Aprobó" : "Solicitó cambios"}</strong> · {fmtDateTime(d.created_at)}{i === vd.length - 1 ? " (vigente)" : ""}</li>)}
                    </ol>
                  </div>
                )}

                {v.state === "published" && (
                  <div className="mt-4">
                    <h3 className="text-base">Comentarios</h3>
                    {vc.length === 0 ? <p className="mt-1 text-sm text-muted">Sin comentarios en esta versión.</p> : (
                      <ul className="mt-2 space-y-3">
                        {vc.filter((c) => !c.parent_id).map((c) => (
                          <li key={c.id} className="rounded-lg bg-paper p-3">
                            <p className="text-sm"><strong>{c.author_name}</strong> <span className="text-muted">({c.author_kind === "owner" ? "tú" : "revisor"}) · {fmtDateTime(c.created_at)}</span>{c.resolved_at && <span className="badge ml-2 border-ok bg-ok-bg text-ok">Resuelto</span>}</p>
                            <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
                            {vc.filter((r) => r.parent_id === c.id).map((r) => (
                              <p key={r.id} className="mt-2 border-l-2 border-line pl-3 text-sm"><strong>{r.author_name}</strong> · {fmtDateTime(r.created_at)}<br />{r.body}</p>
                            ))}
                            {can && (
                              <div className="mt-2 flex flex-wrap items-start gap-3">
                                <ActionForm action="comment.reply" back={back} className="flex flex-1 flex-wrap items-end gap-2">
                                  <input type="hidden" name="piece_id" value={id} /><input type="hidden" name="version_id" value={v.id} /><input type="hidden" name="parent_id" value={c.id} />
                                  <div className="min-w-48 flex-1"><label className="label" htmlFor={`r-${c.id}`}>Responder</label><input className="field" id={`r-${c.id}`} name="body" required maxLength={TEXT.comment} /></div>
                                  <button className={btn("secondary")}>Responder</button>
                                </ActionForm>
                                <ActionForm action="comment.resolve" back={back}>
                                  <input type="hidden" name="piece_id" value={id} /><input type="hidden" name="comment_id" value={c.id} /><input type="hidden" name="resolved" value={c.resolved_at ? "0" : "1"} />
                                  <button className={`${btn("quiet")} mt-6`}>{c.resolved_at ? "Reabrir" : "Marcar como resuelto"}</button>
                                </ActionForm>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <div className="space-y-8">
          {draft && can && (
            <section aria-labelledby="pub" className="card border-ink bg-lime-soft">
              <h2 id="pub" className="text-lg">Borrador de la versión {draft.version_no}</h2>
              <p className="mt-1 text-sm text-muted">Al publicarlo, el cliente lo verá y la pieza quedará <strong>pendiente de revisión</strong>. Una versión publicada ya no se puede modificar. Las decisiones anteriores se conservan.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <ActionForm action="piece.publish" back={back}><input type="hidden" name="piece_id" value={id} /><button className={btn("primary")}>Publicar versión {draft.version_no}</button></ActionForm>
                {draft.version_no > 1 && <ActionForm action="piece.discard" back={back}><input type="hidden" name="piece_id" value={id} /><button className={btn("secondary")}>Descartar borrador</button></ActionForm>}
              </div>
            </section>
          )}

          {can && (
            <section aria-labelledby="edit" className="card">
              <h2 id="edit" className="text-lg">{draft ? `Editar borrador v${draft.version_no}` : "Editar (crea una versión nueva)"}</h2>
              {!draft && <p className="mt-1 text-sm text-muted">Si cambias la imagen o el texto, se crea una versión nueva en borrador. La publicada no cambia hasta que publiques.</p>}
              <ActionForm action="piece.save" back={back} multipart className="mt-3 space-y-4">
                <input type="hidden" name="piece_id" value={id} />
                <div><label className="label" htmlFor="e-title">Título</label><input className="field" id="e-title" name="title" defaultValue={piece.title} required maxLength={TEXT.title} /></div>
                <div><label className="label" htmlFor="e-body">Texto</label><textarea className="field" id="e-body" name="body" defaultValue={base.body} maxLength={TEXT.body} /></div>
                <fieldset>
                  <legend className="label">Imagen</legend>
                  {base.image_object_id && <label className="flex items-center gap-2 text-sm"><input type="radio" name="image_action" value="keep" defaultChecked /> Conservar la actual</label>}
                  <label className="mt-1 flex items-center gap-2 text-sm"><input type="radio" name="image_action" value="replace" defaultChecked={!base.image_object_id ? false : undefined} /> {base.image_object_id ? "Reemplazar por la que elijo abajo" : "Agregar la que elijo abajo"}</label>
                  {base.image_object_id && <label className="mt-1 flex items-center gap-2 text-sm"><input type="radio" name="image_action" value="remove" /> Quitar la imagen</label>}
                  <input className="field mt-2" id="e-image" name="image" type="file" accept="image/jpeg,image/png,image/webp" aria-label="Archivo de imagen nuevo" />
                  <p className="hint">JPEG, PNG o WebP, máximo {fmtBytes(UPLOAD.maxBytes)}.</p>
                </fieldset>
                <div><label className="label" htmlFor="e-alt">Descripción de la imagen</label><input className="field" id="e-alt" name="alt" defaultValue={base.alt_text} maxLength={TEXT.alt} /></div>
                <div><label className="label" htmlFor="e-notes">Notas internas (nunca las ve el cliente)</label><textarea className="field" id="e-notes" name="notes" defaultValue={piece.internal_notes} maxLength={TEXT.notes} /></div>
                <button className={btn("primary")}>Guardar</button>
              </ActionForm>
            </section>
          )}

          <section aria-labelledby="hist" className="card">
            <h2 id="hist" className="text-lg">Historial</h2>
            {history.length === 0 ? <p className="mt-2 text-sm text-muted">Todavía no hay actividad. Aquí verás cada publicación, comentario y decisión de esta pieza.</p> : (
              <ol className="mt-2 space-y-2 text-sm">{history.map((h, i) => <li key={i}><span className="text-muted">{fmtDateTime(h.at)}</span><br />{h.text}</li>)}</ol>
            )}
          </section>

          {(
            <section aria-labelledby="del" className="card">
              <h2 id="del" className="sr-only">Eliminar pieza</h2>
              <details className="rounded-lg border border-danger p-3">
                <summary className="cursor-pointer font-semibold text-danger">Eliminar pieza</summary>
                <p className="mt-2 text-sm">Se eliminarán para siempre esta pieza, sus <strong>{versions.length} versión(es)</strong>, <strong>{comments.length} comentario(s)</strong>, el historial de decisiones y sus archivos. No se restaura el cupo de piezas nuevas del periodo.</p>
                <ActionForm action="piece.delete" back={`/app/proyectos/${piece.project_id}`} className="mt-3 space-y-3">
                  <input type="hidden" name="piece_id" value={id} /><input type="hidden" name="project_id" value={piece.project_id} />
                  <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="confirm" value="on" required className="mt-1 h-5 w-5 accent-[#a1241a]" /> Entiendo que se elimina de forma definitiva.</label>
                  <button className={btn("danger")}>Eliminar pieza</button>
                </ActionForm>
              </details>
            </section>
          )}
        </div>
      </div>
    </AppShell>
  );
}
