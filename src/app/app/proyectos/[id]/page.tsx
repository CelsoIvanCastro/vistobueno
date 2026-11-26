import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell, ExpiredBanner } from "@/components/app-shell";
import { ActionForm, Flash, StatusBadge, btn } from "@/components/ui";
import { REVIEW, TEXT, UPLOAD, fmtBytes, fmtDateTime } from "@/lib/limits";
import { env } from "@/server/env";
import { listPieces, STATUSES } from "@/server/pieces";
import { getProject } from "@/server/projects";
import { listLinks } from "@/server/review";
import { orNotFound, requireOwner } from "@/server/session";
import { isUuid } from "@/server/validate";

export const metadata: Metadata = { title: "Proyecto", robots: { index: false } };
const LABEL: Record<string, string> = { draft: "Borrador", in_review: "En revisión", changes_requested: "Cambios solicitados", approved: "Aprobado" };
const LINK_STATE = { active: "Activo", expired: "Vencido", revoked: "Revocado" } as const;

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const q = await searchParams;
  const { ws, access } = await requireOwner();
  if (!isUuid(id)) notFound();
  const project = await orNotFound(getProject(ws.id, id));
  const [pieces, links] = await Promise.all([listPieces(ws.id, id, q.estado), listLinks(ws.id, id)]);
  const flash = (await cookies()).get("vb_flash_link")?.value;
  const back = `/app/proyectos/${id}`;
  const can = access.writable && !project.archived_at;

  return (
    <AppShell wsName={ws.name} access={access}>
      <ExpiredBanner a={access} />
      <Flash ok={q.ok} err={q.err} />
      <p className="text-sm"><Link className="link" href="/app">← Inicio</Link></p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl">{project.name}</h1>
        {project.is_example && <span className="badge border-warn bg-warn-bg text-warn">Ejemplo</span>}
        {project.archived_at && <span className="badge border-edge bg-card text-ink">Archivado</span>}
      </div>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_24rem]">
        <div className="space-y-8">
          <section aria-labelledby="piezas">
            <h2 id="piezas" className="text-xl">Piezas</h2>
            <form method="get" className="mt-3 flex flex-wrap items-end gap-3">
              <div><label className="label" htmlFor="estado">Estado</label>
                <select className="field" id="estado" name="estado" defaultValue={q.estado ?? ""}>
                  <option value="">Todos</option>{STATUSES.map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}
                </select></div>
              <button className={btn("secondary")}>Filtrar</button>
            </form>
            {pieces.length === 0 ? <p className="mt-3 text-muted">{q.estado ? "Ninguna pieza con ese estado." : "Todavía no hay piezas. Crea la primera abajo."}</p> : (
              <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-card">
                {pieces.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div><Link className="link font-semibold" href={`/app/piezas/${p.id}`}>{p.title}</Link>
                      <p className="text-sm text-muted">{p.published_no ? `Versión publicada ${p.published_no}` : "Sin publicar"}{p.draft_id ? ` · borrador v${p.draft_no}` : ""}{p.open_comments ? ` · ${p.open_comments} sin resolver` : ""}</p></div>
                    <StatusBadge status={p.status} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="nueva">
            <h2 id="nueva" className="text-xl">Nueva pieza</h2>
            {can ? (
              <ActionForm action="piece.create" back={back} multipart className="card mt-3 space-y-4">
                <input type="hidden" name="project_id" value={id} />
                <div><label className="label" htmlFor="title">Título</label><input className="field" id="title" name="title" required maxLength={TEXT.title} /></div>
                <div><label className="label" htmlFor="body">Texto de la pieza</label>
                  <textarea className="field" id="body" name="body" maxLength={TEXT.body} aria-describedby="body-h" />
                  <p className="hint" id="body-h">Texto plano, hasta {TEXT.body} caracteres. Necesitas texto, imagen o ambos.</p></div>
                <div><label className="label" htmlFor="image">Imagen (opcional)</label>
                  <input className="field" id="image" name="image" type="file" accept="image/jpeg,image/png,image/webp" aria-describedby="image-h" />
                  <p className="hint" id="image-h">JPEG, PNG o WebP. Máximo {fmtBytes(UPLOAD.maxBytes)} y {UPLOAD.maxSide} px por lado. Se valida el contenido real del archivo.</p></div>
                <div><label className="label" htmlFor="alt">Descripción de la imagen (texto alternativo)</label>
                  <input className="field" id="alt" name="alt" maxLength={TEXT.alt} aria-describedby="alt-h" />
                  <p className="hint" id="alt-h">Ayuda a personas que usan lector de pantalla. Describe lo que se ve.</p></div>
                <div><label className="label" htmlFor="notes">Notas internas (nunca las ve el cliente)</label>
                  <textarea className="field" id="notes" name="notes" maxLength={TEXT.notes} /></div>
                <button className={btn("primary")}>Crear pieza como borrador</button>
              </ActionForm>
            ) : <p className="mt-2 text-muted">{project.archived_at ? "Reactiva el proyecto para agregar piezas." : "Renueva tu acceso para crear piezas."}</p>}
          </section>
        </div>

        <div className="space-y-8">
          <section aria-labelledby="compartir" className="card">
            <h2 id="compartir" className="text-lg">Compartir con tu cliente</h2>
            {project.is_example ? <p className="mt-2 text-sm text-muted">El proyecto de ejemplo no se comparte. Crea un proyecto real para compartir.</p> : (
              <>
                <p className="mt-2 text-sm text-muted"><strong>Un enlace es una autorización para quien lo posee:</strong> cualquiera que lo tenga puede ver las piezas <em>publicadas</em> de este proyecto, comentar y decidir, sin crear cuenta. Vence a los {REVIEW.linkDays} días y puedes renovarlo o revocarlo. Compártelo solo con quien corresponda.</p>
                {flash && (
                  <div className="mt-3 rounded-lg border border-ok bg-ok-bg p-3" role="status">
                    <p className="font-semibold text-ok">Copia tu enlace ahora; por seguridad no lo volveremos a mostrar:</p>
                    <label className="label mt-2" htmlFor="newlink">Enlace de revisión</label>
                    <input className="field" id="newlink" readOnly value={`${env().origin}/r/${flash}`} />
                  </div>
                )}
                {can && <ActionForm action="link.create" back={back} className="mt-3"><input type="hidden" name="project_id" value={id} /><button className={btn("primary")}>Crear enlace de revisión</button></ActionForm>}
                {links.length > 0 && (
                  <ul className="mt-4 space-y-3 text-sm">
                    {links.map((l) => (
                      <li key={l.id} className="rounded-lg border border-line p-3">
                        <p><strong>{LINK_STATE[l.state]}</strong> · creado {fmtDateTime(l.created_at)}</p>
                        <p className="text-muted">{l.state === "revoked" ? `Revocado ${fmtDateTime(l.revoked_at!)}` : `${l.state === "expired" ? "Venció" : "Vence"} ${fmtDateTime(l.expires_at)}`}</p>
                        {l.state !== "revoked" && (
                          <div className="mt-2 flex flex-wrap gap-2">
                            {access.writable && <ActionForm action="link.renew" back={back}><input type="hidden" name="link_id" value={l.id} /><input type="hidden" name="project_id" value={id} /><button className={btn("secondary")}>Renovar 30 días</button></ActionForm>}
                            <ActionForm action="link.revoke" back={back}><input type="hidden" name="link_id" value={l.id} /><input type="hidden" name="project_id" value={id} /><button className={btn("secondary")}>Revocar</button></ActionForm>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          <section aria-labelledby="ajustes" className="card space-y-4">
            <h2 id="ajustes" className="text-lg">Ajustes del proyecto</h2>
            {access.writable && (
              <ActionForm action="project.rename" back={back} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="id" value={id} />
                <div className="min-w-40 flex-1"><label className="label" htmlFor="rename">Nombre</label><input className="field" id="rename" name="name" defaultValue={project.name} required maxLength={80} /></div>
                <button className={btn("secondary")}>Renombrar</button>
              </ActionForm>
            )}
            {access.writable && (project.archived_at ? (
              <ActionForm action="project.unarchive" back={back}><input type="hidden" name="id" value={id} /><button className={btn("secondary")}>Reactivar proyecto</button><p className="hint">Si ya tienes el máximo de proyectos activos, no podrás reactivarlo.</p></ActionForm>
            ) : (
              <ActionForm action="project.archive" back={back}><input type="hidden" name="id" value={id} /><button className={btn("secondary")}>Archivar proyecto</button>
                <p className="hint">Libera un cupo de proyectos activos y corta el acceso de los enlaces. No libera almacenamiento.</p></ActionForm>
            ))}
            <details className="rounded-lg border border-danger p-3">
              <summary className="cursor-pointer font-semibold text-danger">Eliminar proyecto</summary>
              <p className="mt-2 text-sm">Se eliminarán para siempre: este proyecto, sus <strong>{pieces.length} pieza(s)</strong>, todas sus versiones, comentarios, decisiones, enlaces y archivos. Esto libera almacenamiento y no se puede deshacer.</p>
              <ActionForm action="project.delete" back={back} className="mt-3 space-y-3">
                <input type="hidden" name="id" value={id} />
                <div><label className="label" htmlFor="confirm">Escribe el nombre del proyecto para confirmar</label><input className="field" id="confirm" name="confirm" required autoComplete="off" aria-describedby="confirm-h" /><p className="hint" id="confirm-h">Debe coincidir exactamente con «{project.name}».</p></div>
                <button className={btn("danger")}>Eliminar definitivamente</button>
              </ActionForm>
            </details>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
