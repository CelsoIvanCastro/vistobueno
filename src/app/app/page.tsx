import type { Metadata } from "next";
import Link from "next/link";
import { AppShell, ExpiredBanner } from "@/components/app-shell";
import { ActionForm, Flash, Meter, StatusBadge, btn } from "@/components/ui";
import { PLAN, fmtBytes, fmtDate } from "@/lib/limits";
import { listAllPieces, listPending, STATUSES } from "@/server/pieces";
import { listProjects } from "@/server/projects";
import { requireOwner } from "@/server/session";
import { isUuid } from "@/server/validate";
import { loadUsage } from "@/server/workspace";

export const metadata: Metadata = { title: "Inicio", robots: { index: false } };
const LABEL: Record<string, string> = { draft: "Borrador", in_review: "En revisión", changes_requested: "Cambios solicitados", approved: "Aprobado" };

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const { ws, access } = await requireOwner();
  const projectFilter = isUuid(q.proyecto) ? q.proyecto : undefined;
  const [projects, pending, usage, filtered] = await Promise.all([
    listProjects(ws.id), listPending(ws.id), loadUsage(ws, access),
    listAllPieces(ws.id, { projectId: projectFilter, status: q.estado }),
  ]);
  const real = projects.filter((p) => !p.is_example);
  const hasExample = projects.some((p) => p.is_example);
  const filtering = Boolean(projectFilter || q.estado);

  return (
    <AppShell wsName={ws.name} access={access}>
      <ExpiredBanner a={access} />
      <Flash ok={q.ok} err={q.err} />
      <h1 className="text-3xl">Tu espacio</h1>

      {real.length === 0 && (
        <section aria-labelledby="pasos" className="card mt-6 border-ink bg-lime-soft">
          <h2 id="pasos" className="text-xl">Empieza en tres pasos</h2>
          <ol className="mt-3 grid gap-4 md:grid-cols-3">
            <li><strong>1. Crea un proyecto</strong><br /><span className="text-muted">Un proyecto es el trabajo de un cliente.</span></li>
            <li><strong>2. Sube y publica una pieza</strong><br /><span className="text-muted">Imagen con su texto. Al publicarla queda en revisión.</span></li>
            <li><strong>3. Comparte el enlace</strong><br /><span className="text-muted">Tu cliente comenta y decide sin crear cuenta.</span></li>
          </ol>
          {!hasExample && access.writable && (
            <ActionForm action="project.example" back="/app" className="mt-4">
              <button className={btn("secondary")}>Crear proyecto de ejemplo (opcional)</button>
              <p className="hint">Se marca como ejemplo y no cuenta como proyecto activo, pero sus 2 piezas sí cuentan en tu cupo de piezas nuevas y sus imágenes ocupan almacenamiento. Lo puedes eliminar, pero borrarlo no devuelve ese cupo.</p>
            </ActionForm>
          )}
        </section>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-8">
          <section aria-labelledby="nuevo">
            <h2 id="nuevo" className="text-xl">Nuevo proyecto</h2>
            {access.writable ? (
              <ActionForm action="project.create" back="/app" className="mt-3 flex flex-wrap items-end gap-3">
                <div className="min-w-60 flex-1"><label className="label" htmlFor="pname">Nombre (por ejemplo, el cliente)</label>
                  <input className="field" id="pname" name="name" required maxLength={80} /></div>
                <button className={btn("primary")}>Crear proyecto</button>
              </ActionForm>
            ) : <p className="mt-2 text-muted">Renueva para crear proyectos nuevos.</p>}
            {usage.limits && usage.activeProjects >= usage.limits.projects && access.writable && <p className="hint">Llegaste al límite de proyectos activos de tu plan; archiva uno para crear otro.</p>}
          </section>

          <section aria-labelledby="pendientes">
            <h2 id="pendientes" className="text-xl">Requieren tu atención</h2>
            {pending.length === 0 ? <p className="mt-2 text-muted">Nada pendiente. Aquí aparecerán cambios solicitados, comentarios sin resolver y borradores sin publicar.</p> : (
              <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-card">
                {pending.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div><Link className="link font-semibold" href={`/app/piezas/${p.id}`}>{p.title}</Link><span className="text-sm text-muted"> · {p.project_name}</span>
                      <p className="text-sm text-muted">
                        {p.status === "changes_requested" && "Pidieron cambios. "}{p.open_comments > 0 && `${p.open_comments} comentario(s) sin resolver. `}{p.draft_id && `Borrador de la versión ${p.draft_no} sin publicar.`}
                      </p></div>
                    <StatusBadge status={p.status} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="proyectos">
            <h2 id="proyectos" className="text-xl">Proyectos</h2>
            {projects.length === 0 ? <p className="mt-2 text-muted">Todavía no tienes proyectos. Crea el primero arriba, con el nombre de tu cliente, y publica ahí su primera pieza.</p> : (
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">
                {projects.map((p) => (
                  <li key={p.id} className="card">
                    <Link className="link text-lg font-semibold" href={`/app/proyectos/${p.id}`}>{p.name}</Link>
                    <p className="mt-1 text-sm text-muted">{p.pieces} pieza(s) · {p.waiting} publicada(s)</p>
                    <p className="mt-2 flex flex-wrap gap-2">
                      {p.is_example && <span className="badge border-warn bg-warn-bg text-warn">Ejemplo</span>}
                      {p.archived_at && <span className="badge border-edge bg-card text-ink">Archivado</span>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="piezas">
            <h2 id="piezas" className="text-xl">Piezas</h2>
            <form method="get" className="mt-3 flex flex-wrap items-end gap-3">
              <div><label className="label" htmlFor="f-proyecto">Proyecto</label>
                <select className="field" id="f-proyecto" name="proyecto" defaultValue={projectFilter ?? ""}>
                  <option value="">Todos</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select></div>
              <div><label className="label" htmlFor="f-estado">Estado</label>
                <select className="field" id="f-estado" name="estado" defaultValue={q.estado ?? ""}>
                  <option value="">Todos</option>{STATUSES.map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}
                </select></div>
              <button className={btn("secondary")}>Filtrar</button>
              {filtering && <Link className="link" href="/app">Quitar filtros</Link>}
            </form>
            {filtered.length === 0 ? <p className="mt-3 text-muted">{filtering ? "Ninguna pieza coincide con esos filtros." : "Aún no hay piezas. Entra a un proyecto y crea la primera como borrador; tu cliente no la ve hasta que la publiques."}</p> : (
              <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-card">
                {filtered.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div><Link className="link font-semibold" href={`/app/piezas/${p.id}`}>{p.title}</Link><span className="text-sm text-muted"> · {p.project_name}{p.published_no ? ` · v${p.published_no}` : ""}</span></div>
                    <StatusBadge status={p.status} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside aria-labelledby="uso" className="card h-fit space-y-4">
          <h2 id="uso" className="text-lg">Tu plan</h2>
          {usage.limits ? (
            <>
              <Meter label="Proyectos activos" used={usage.activeProjects} max={usage.limits.projects} />
              <Meter label={access.tier === "paid" ? "Piezas nuevas del periodo" : "Piezas nuevas de la prueba"} used={usage.piecesUsed} max={usage.limits.pieces} />
              <Meter label="Almacenamiento" used={usage.storageBytes} max={usage.limits.bytes} format={fmtBytes} />
              <p className="text-sm text-muted">Hasta {PLAN.paid.versions} versiones por pieza. {access.tier === "trial" ? `La prueba termina el ${fmtDate(access.trialEndsAt!)}.` : `Acceso hasta el ${fmtDate(access.accessEndsAt!)}.`}</p>
            </>
          ) : <p className="text-sm text-muted">Acceso vencido.</p>}
          <Link className="link text-sm" href="/app/cuenta">Cuenta, pagos y límites</Link>
        </aside>
      </div>
    </AppShell>
  );
}
