import sharp from "sharp";
import { EXAMPLE_TEXT, exampleSvg, type ExampleVariant } from "@/lib/example-art";
import { now } from "./clock";
import { DomainError, notFound } from "./errors";
import { db, tx } from "./db";
import { cancelObject, gcObjects, processDeletions, reserveObject, type Reserved } from "./files";
import { lockProject, lockWorkspace } from "./locks";
import { track, requireWritable, type Workspace } from "./workspace";
import { sniff } from "./images";

export type ProjectRow = {
  id: string; name: string; is_example: boolean; archived_at: Date | null; created_at: Date;
  pieces: number; waiting: number;
};

export const listProjects = (wsId: string) =>
  db.q<ProjectRow>(
    `select pr.id, pr.name, pr.is_example, pr.archived_at, pr.created_at,
       (select count(*)::int from pieces p where p.project_id = pr.id) as pieces,
       (select count(*)::int from pieces p where p.project_id = pr.id and exists (select 1 from piece_versions v where v.piece_id = p.id and v.state = 'published')) as waiting
     from projects pr where pr.workspace_id = $1 order by pr.archived_at nulls first, pr.created_at desc`,
    [wsId],
  );

export const getProject = async (wsId: string, id: string) => {
  const p = await db.one<{ id: string; name: string; is_example: boolean; archived_at: Date | null; created_at: Date }>(
    "select id, name, is_example, archived_at, created_at from projects where id = $1 and workspace_id = $2",
    [id, wsId],
  );
  if (!p) throw notFound();
  return p;
};

export async function createProject(ws: Workspace, name: string) {
  return tx(async (t) => {
    await lockWorkspace(t, ws.id, "update"); // el trigger de límites bloquea el espacio: primero y en modo update
    await requireWritable(ws.id, t);
    const p = await t.one<{ id: string }>("insert into projects(workspace_id, name) values ($1,$2) returning id", [ws.id, name]);
    await track(ws.id, "first_project", t);
    return p!.id;
  });
}

export async function renameProject(wsId: string, id: string, name: string) {
  await tx(async (t) => {
    await lockWorkspace(t, wsId, "share");
    await lockProject(t, wsId, id, "update");
    await requireWritable(wsId, t);
    await t.q("update projects set name = $2 where id = $1", [id, name]);
  });
}

// Archivar libera un cupo de proyectos activos; NO libera almacenamiento. Se coordina con las decisiones de los
// revisores mediante el bloqueo del proyecto (ver locks.ts): una decisión que ya tomó el proyecto se confirma antes del
// archivo; si el archivo se confirma primero, la decisión posterior se rechaza. Reactivar dispara el trigger de límite
// de proyectos (bloquea el espacio), por eso ahí el espacio se toma en modo update desde el principio.
export async function setArchived(wsId: string, id: string, archived: boolean) {
  await tx(async (t) => {
    await lockWorkspace(t, wsId, archived ? "share" : "update");
    await lockProject(t, wsId, id, "update");
    await requireWritable(wsId, t);
    await t.q("update projects set archived_at = $2 where id = $1", [id, archived ? now() : null]);
  });
}

export async function deleteProject(wsId: string, id: string, confirmName: string) {
  await tx(async (t) => {
    await lockWorkspace(t, wsId, "share");
    const p = await lockProject(t, wsId, id, "update");
    if (confirmName !== p.name) throw new DomainError("confirm_mismatch", 400, "confirm");
    await t.q("delete from projects where id = $1 and workspace_id = $2", [id, wsId]);
    await gcObjects(wsId, t); // cada archivo dado de baja deja su tarea de borrado
  });
  await processDeletions({ wsId }); // reintentable: lo que falle queda en la cola persistente
}

// Proyecto de ejemplo opcional, marcado y eliminable. Sus dos muestras CUENTAN en la cuota de piezas como cualquier
// pieza (0009): borrar o recrear el ejemplo nunca devuelve cuota ni regala altas. No cuenta en el cupo de proyectos
// activos ni en las métricas. Todo-o-nada en una transacción; las imágenes pasan por el mismo flujo de subida.
export async function createExampleProject(ws: Workspace): Promise<string> {
  await requireWritable(ws.id);
  const existing = await db.one<{ id: string }>("select id from projects where workspace_id = $1 and is_example", [ws.id]);
  if (existing) return existing.id;
  const objs: Reserved[] = [];
  try {
    for (const v of [1, 2] as ExampleVariant[]) {
      const png = await sharp(Buffer.from(exampleSvg(v))).png().toBuffer();
      objs.push(await reserveObject(ws.id, { mime: sniff(png)!, width: 800, height: 1000 }, png));
    }
    const out = await tx(async (t) => {
      await lockWorkspace(t, ws.id, "update");
      const dup = await t.one<{ id: string }>("select id from projects where workspace_id = $1 and is_example", [ws.id]);
      if (dup) return { id: dup.id, created: false };
      const p = await t.one<{ id: string }>("insert into projects(workspace_id, name, is_example) values ($1,'Ejemplo: Café Brasa',true) returning id", [ws.id]);
      for (const [i, v] of ([1, 2] as ExampleVariant[]).entries()) {
        const title = v === 1 ? "Cartel de temporada (ejemplo)" : "Cartel, versión con horario (ejemplo)";
        const pc = await t.one<{ id: string }>("insert into pieces(workspace_id, project_id, title) values ($1,$2,$3) returning id", [ws.id, p!.id, title]);
        await t.q(
          "insert into piece_versions(workspace_id, piece_id, version_no, body, alt_text, image_object_id, state, published_at, title) values ($1,$2,1,$3,$4,$5,'published',$6,$7)",
          [ws.id, pc!.id, EXAMPLE_TEXT[v], "Cartel ficticio de Café Brasa con el texto de la promoción de otoño.", objs[i].id, now(), title],
        );
        await t.q("update storage_objects set status = 'ready' where id = $1", [objs[i].id]);
      }
      return { id: p!.id, created: true };
    });
    if (!out.created) for (const o of objs) await cancelObject(o.id);
    return out.id;
  } catch (e) {
    for (const o of objs) await cancelObject(o.id);
    throw e;
  }
}
