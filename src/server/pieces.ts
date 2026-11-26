import { TEXT } from "@/lib/limits";
import { now } from "./clock";
import { DomainError, notFound } from "./errors";
import { db, snapshot, tx, type Q } from "./db";
import { lockProject, lockWorkspace, type LockMode } from "./locks";
import { cancelObject, gcObjects, processDeletions, reserveObject, type Reserved } from "./files";
import { validateImage } from "./images";
import { cleanText } from "./validate";
import { requireWritable, type Workspace } from "./workspace";

export type PieceStatus = "draft" | "in_review" | "changes_requested" | "approved";
export type PieceRow = {
  id: string; title: string; project_id: string; created_at: Date;
  published_version_id: string | null; published_no: number | null; status: PieceStatus;
  decision_by: string | null; decided_at: Date | null; draft_id: string | null; draft_no: number | null; open_comments: number;
};
export type FileInput = { buffer: Buffer; type: string; name: string };

// Estado = publicación (versiones publicadas) + decisión vigente de la versión publicada más reciente.
// La decisión no se guarda en la pieza: el historial de decisiones es independiente y de solo-agregado.
export const PIECE_SQL = `select p.id, p.title, p.project_id, p.created_at,
  pv.title published_title, pv.id published_version_id, pv.version_no published_no,
  case when pv.id is null then 'draft' when d.decision is null then 'in_review'
       when d.decision = 'approved' then 'approved' else 'changes_requested' end as status,
  d.reviewer_name decision_by, d.created_at decided_at, dr.id draft_id, dr.version_no draft_no,
  (select count(*)::int from comments c where c.version_id = pv.id and c.author_kind = 'reviewer' and c.resolved_at is null) open_comments
 from pieces p
 left join lateral (select id, version_no, title from piece_versions v where v.piece_id = p.id and v.state = 'published' order by version_no desc limit 1) pv on true
 left join lateral (select decision, reviewer_name, created_at from decisions x where x.version_id = pv.id order by x.id desc limit 1) d on true
 left join piece_versions dr on dr.piece_id = p.id and dr.state = 'draft'`;

export const STATUSES: PieceStatus[] = ["draft", "in_review", "changes_requested", "approved"];

export const listPieces = (wsId: string, projectId: string, status?: string) =>
  db.q<PieceRow>(
    `select * from (${PIECE_SQL} where p.workspace_id = $1 and p.project_id = $2) x
     ${status && STATUSES.includes(status as PieceStatus) ? "where status = $3" : ""} order by created_at desc`,
    status && STATUSES.includes(status as PieceStatus) ? [wsId, projectId, status] : [wsId, projectId],
  );

// Lo que requiere atención del propietario: cambios solicitados, comentarios sin resolver o borradores sin publicar.
export const listPending = (wsId: string) =>
  db.q<PieceRow & { project_name: string }>(
    `select x.*, pr.name project_name from (${PIECE_SQL} where p.workspace_id = $1) x
     join projects pr on pr.id = x.project_id and pr.archived_at is null
     where x.status = 'changes_requested' or x.open_comments > 0 or x.draft_id is not null
     order by x.created_at desc limit 50`,
    [wsId],
  );

export async function getPieceDetail(wsId: string, pieceId: string) {
  return snapshot(async (q) => {
  const piece = await q.one<PieceRow & { project_name: string; project_archived: boolean; internal_notes: string }>(
    `select x.*, pr.name project_name, (pr.archived_at is not null) project_archived, p2.internal_notes
       from (${PIECE_SQL} where p.id = $1 and p.workspace_id = $2) x
       join pieces p2 on p2.id = x.id join projects pr on pr.id = x.project_id`,
    [pieceId, wsId],
  );
  if (!piece) throw notFound();
  const versions = await q.q<{ id: string; version_no: number; state: "draft" | "published"; title: string | null; body: string; alt_text: string; image_object_id: string | null; published_at: Date | null; created_at: Date }>(
      "select id, version_no, state, title, body, alt_text, image_object_id, published_at, created_at from piece_versions where piece_id = $1 order by version_no desc",
      [pieceId],
    );
  const comments = await q.q<{ id: string; version_id: string; parent_id: string | null; author_kind: "owner" | "reviewer"; author_name: string; body: string; resolved_at: Date | null; created_at: Date }>(
      "select id, version_id, parent_id, author_kind, author_name, body, resolved_at, created_at from comments where piece_id = $1 order by created_at",
      [pieceId],
    );
  const decisions = await q.q<{ id: number; version_id: string; decision: "approved" | "changes_requested"; reviewer_name: string; created_at: Date }>(
      "select id, version_id, decision, reviewer_name, created_at from decisions where piece_id = $1 order by id",
      [pieceId],
    );
  return { piece, versions, comments, decisions };
  });
}

type Fields = { title: string; body: string; alt: string; notes: string };
const fields = (i: { title?: unknown; body?: unknown; alt?: unknown; notes?: unknown }, titleRequired: boolean): Partial<Fields> => ({
  title: i.title === undefined && !titleRequired ? undefined : cleanText(i.title, TEXT.title, "title", { required: true }),
  body: cleanText(i.body, TEXT.body, "body", { multiline: true }),
  alt: cleanText(i.alt, TEXT.alt, "alt"),
  notes: i.notes === undefined ? undefined : cleanText(i.notes, TEXT.notes, "notes", { multiline: true }),
});

async function reserveFrom(ws: Workspace, file: FileInput): Promise<Reserved> {
  const img = await validateImage(file.buffer, { declaredType: file.type, filename: file.name });
  await requireWritable(ws.id);
  return reserveObject(ws.id, img, file.buffer);
}

// Cadena de bloqueos de una pieza del propietario, en el orden común (ver locks.ts): espacio → proyecto → pieza.
async function lockPieceChain(t: Q, wsId: string, pieceId: string, mode: { workspace: LockMode; project: LockMode }) {
  const ref = await t.one<{ project_id: string }>("select project_id from pieces where id = $1 and workspace_id = $2", [pieceId, wsId]);
  if (!ref) throw notFound();
  await lockWorkspace(t, wsId, mode.workspace);
  const project = await lockProject(t, wsId, ref.project_id, mode.project);
  const piece = await t.one("select id from pieces where id = $1 and workspace_id = $2 for update", [pieceId, wsId]);
  if (!piece) throw notFound();
  return project;
}

export async function createPiece(
  ws: Workspace,
  projectId: string,
  input: { title: unknown; body: unknown; alt: unknown; notes?: unknown; file?: FileInput | null },
): Promise<string> {
  const f = fields(input, true) as Fields;
  if (!f.body && !input.file) throw new DomainError("piece_empty", 400, "body");
  const reserved = input.file ? await reserveFrom(ws, input.file) : null;
  try {
    return await tx(async (t) => {
      await lockWorkspace(t, ws.id, "update"); // el trigger de cuota bloquea el espacio: se toma primero y en modo update
      const proj = await lockProject(t, ws.id, projectId, "share");
      if (proj.archived_at) throw new DomainError("project_archived", 409);
      const piece = await t.one<{ id: string }>(
        "insert into pieces(workspace_id, project_id, title, internal_notes) values ($1,$2,$3,$4) returning id",
        [ws.id, projectId, f.title, f.notes ?? ""],
      );
      await t.q(
        "insert into piece_versions(workspace_id, piece_id, version_no, body, alt_text, image_object_id, title) values ($1,$2,1,$3,$4,$5,$6)",
        [ws.id, piece!.id, f.body, f.alt, reserved?.id ?? null, f.title],
      );
      if (reserved) await t.q("update storage_objects set status = 'ready' where id = $1", [reserved.id]);
      return piece!.id;
    });
  } catch (e) {
    if (reserved) await cancelObject(reserved.id);
    throw e;
  }
}

// Edita el borrador; si no hay borrador y cambia el contenido, nace una versión nueva (la publicada no se toca).
export async function saveDraft(
  ws: Workspace,
  pieceId: string,
  input: { title?: unknown; body: unknown; alt: unknown; notes?: unknown; image: "keep" | "replace" | "remove"; file?: FileInput | null },
): Promise<{ versionNo: number; createdNew: boolean }> {
  const f = fields(input, false);
  if (input.image === "replace" && !input.file) throw new DomainError("required", 400, "image");
  const reserved = input.image === "replace" ? await reserveFrom(ws, input.file!) : null;
  try {
    const out = await tx(async (t) => {
      const proj = await lockPieceChain(t, ws.id, pieceId, { workspace: "share", project: "share" });
      await requireWritable(ws.id, t);
      if (proj.archived_at) throw new DomainError("project_archived", 409);
      const base = (await t.one<{ id: string; version_no: number; state: string; body: string; alt_text: string; image_object_id: string | null; title: string }>(
        // title: el de la versión (las anteriores a 0011 sin título usan el de trabajo de la pieza)
        "select v.id, v.version_no, v.state, v.body, v.alt_text, v.image_object_id, coalesce(v.title, p.title) title from piece_versions v join pieces p on p.id = v.piece_id where v.piece_id = $1 order by v.version_no desc limit 1",
        [pieceId],
      ))!;
      const title = f.title ?? base.title;
      const imageId = input.image === "remove" ? null : input.image === "replace" ? reserved!.id : base.image_object_id;
      if (!f.body && !imageId) throw new DomainError("piece_empty", 400, "body");
      let versionNo = base.version_no;
      let createdNew = false;
      if (base.state === "draft") {
        await t.q("update piece_versions set body = $2, alt_text = $3, image_object_id = $4, title = $5 where id = $1", [base.id, f.body, f.alt, imageId, title]);
      } else if (f.body !== base.body || f.alt !== base.alt_text || imageId !== base.image_object_id || title !== base.title) {
        // El título es parte de la versión: cambiarlo también crea un borrador nuevo (la versión publicada no se toca).
        versionNo = base.version_no + 1;
        createdNew = true;
        await t.q(
          "insert into piece_versions(workspace_id, piece_id, version_no, body, alt_text, image_object_id, title) values ($1,$2,$3,$4,$5,$6,$7)",
          [ws.id, pieceId, versionNo, f.body, f.alt, imageId, title],
        );
      }
      if (reserved) await t.q("update storage_objects set status = 'ready' where id = $1", [reserved.id]);
      // pieces.title es el título de TRABAJO del propietario (el del borrador si lo hay); el revisor lee el de la versión publicada.
      await t.q("update pieces set title = $2, internal_notes = coalesce($3, internal_notes) where id = $1", [pieceId, title, f.notes ?? null]);
      await gcObjects(ws.id, t);
      return { versionNo, createdNew };
    });
    await processDeletions({ wsId: ws.id }).catch(() => {});
    return out;
  } catch (e) {
    if (reserved) await cancelObject(reserved.id);
    throw e;
  }
}

// Publicar deja la versión inmutable y pendiente de revisión; las decisiones anteriores se conservan.
export async function publishDraft(wsId: string, pieceId: string): Promise<number> {
  return tx(async (t) => {
    const proj = await lockPieceChain(t, wsId, pieceId, { workspace: "share", project: "share" });
    await requireWritable(wsId, t);
    if (proj.archived_at) throw new DomainError("project_archived", 409);
    const d = await t.one<{ id: string; version_no: number }>("select id, version_no from piece_versions where piece_id = $1 and state = 'draft' for update", [pieceId]);
    if (!d) throw new DomainError("no_draft", 409);
    // El título es parte de la versión y se fija AL PUBLICAR (después es inmutable). Un borrador heredado de antes de 0011 no
    // lo tiene: se captura el título de trabajo vigente (el que el propietario ve y edita junto a ese borrador), en la
    // misma transacción y con la pieza ya bloqueada (lockPieceChain), de modo que nada lo cambia entre leerlo y publicar.
    await t.q(
      "update piece_versions v set state = 'published', published_at = $2, title = coalesce(v.title, (select p.title from pieces p where p.id = v.piece_id)) where v.id = $1",
      [d.id, now()],
    );
    return d.version_no;
  });
}

export async function discardDraft(wsId: string, pieceId: string) {
  await tx(async (t) => {
    await lockPieceChain(t, wsId, pieceId, { workspace: "share", project: "share" });
    await requireWritable(wsId, t);
    const d = await t.one<{ id: string; version_no: number }>("select id, version_no from piece_versions where piece_id = $1 and state = 'draft'", [pieceId]);
    if (!d) throw new DomainError("no_draft", 409);
    if (d.version_no === 1) throw new DomainError("cannot_discard_first", 409);
    await t.q("delete from piece_versions where id = $1", [d.id]);
    // el título de trabajo vuelve al de la última versión publicada
    await t.q(
      "update pieces set title = coalesce((select title from piece_versions where piece_id = $1 and state = 'published' and title is not null order by version_no desc limit 1), title) where id = $1",
      [pieceId],
    );
    await gcObjects(wsId, t);
  });
  await processDeletions({ wsId }).catch(() => {});
}

export async function deletePiece(wsId: string, pieceId: string) {
  await tx(async (t) => {
    await lockPieceChain(t, wsId, pieceId, { workspace: "share", project: "share" });
    const r = await t.q("delete from pieces where id = $1 and workspace_id = $2 returning id", [pieceId, wsId]);
    if (!r.length) throw notFound();
    await gcObjects(wsId, t);
  });
  await processDeletions({ wsId }).catch(() => {});
}

export async function ownerComment(ws: Workspace, pieceId: string, versionId: string, body: unknown, parentId?: string | null) {
  const text = cleanText(body, TEXT.comment, "body", { required: true, multiline: true });
  return tx(async (t) => {
    const proj = await lockPieceChain(t, ws.id, pieceId, { workspace: "share", project: "share" });
    await requireWritable(ws.id, t);
    if (proj.archived_at) throw new DomainError("project_archived", 409);
    const v = await t.one(
      "select v.id from piece_versions v join pieces p on p.id = v.piece_id where v.id = $1 and p.id = $2 and p.workspace_id = $3 and v.state = 'published'",
      [versionId, pieceId, ws.id],
    );
    if (!v) throw notFound();
    if (parentId) {
      const par = await t.one("select id from comments where id = $1 and version_id = $2 and parent_id is null", [parentId, versionId]);
      if (!par) throw notFound();
    }
    const c = await t.one<{ id: string }>(
      "insert into comments(workspace_id, piece_id, version_id, parent_id, author_kind, author_name, body) values ($1,$2,$3,$4,'owner',$5,$6) returning id",
      [ws.id, pieceId, versionId, parentId ?? null, ws.name.slice(0, TEXT.person), text],
    );
    return c!.id;
  });
}

export async function resolveComment(wsId: string, commentId: string, resolved: boolean) {
  await requireWritable(wsId);
  const r = await db.q("update comments set resolved_at = $3 where id = $1 and workspace_id = $2 returning id", [commentId, wsId, resolved ? now() : null]);
  if (!r.length) throw notFound();
}

// Todas las piezas del espacio con filtros por proyecto y estado (panel principal).
export const listAllPieces = (wsId: string, f: { projectId?: string; status?: string }) => {
  const st = f.status && STATUSES.includes(f.status as PieceStatus) ? f.status : null;
  const params: unknown[] = [wsId];
  let where = "";
  if (f.projectId) { params.push(f.projectId); where += ` and p.project_id = $${params.length}`; }
  let outer = "";
  if (st) { params.push(st); outer = `where x.status = $${params.length}`; }
  return db.q<PieceRow & { project_name: string }>(
    `select x.*, pr.name project_name from (${PIECE_SQL} where p.workspace_id = $1${where}) x
     join projects pr on pr.id = x.project_id ${outer} order by x.created_at desc limit 100`,
    params,
  );
};
