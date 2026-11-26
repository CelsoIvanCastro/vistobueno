import { createHash, randomBytes, randomUUID } from "node:crypto";
import { REVIEW, TEXT, addDays } from "@/lib/limits";
import { publicVersionTitle } from "@/lib/titles";
import { now } from "./clock";
import { DomainError, notFound } from "./errors";
import { db, snapshot, tx, type Q } from "./db";
import { isUuid } from "./validate";
import { lockProject, lockWorkspace } from "./locks";
import { cleanText } from "./validate";
import { loadAccess, requireWritable, track, type Workspace } from "./workspace";
import { PIECE_SQL, type PieceRow } from "./pieces";

const hash = (secret: string) => createHash("sha256").update(secret).digest();
// 256 bits aleatorios: con esa entropía basta SHA-256 (no hace falta hash lento ni sal).
const newSecret = () => randomBytes(32).toString("base64url");

// ───────────── Enlaces (propietario) ─────────────
export type LinkRow = { id: string; expires_at: Date; revoked_at: Date | null; created_at: Date; state: "active" | "expired" | "revoked" };

export async function listLinks(wsId: string, projectId: string): Promise<LinkRow[]> {
  const rows = await db.q<Omit<LinkRow, "state">>(
    "select id, expires_at, revoked_at, created_at from review_links where project_id = $1 and workspace_id = $2 order by created_at desc",
    [projectId, wsId],
  );
  const n = now();
  return rows.map((r) => ({ ...r, state: r.revoked_at ? "revoked" : r.expires_at <= n ? "expired" : "active" }));
}

// El secreto solo se devuelve aquí, una vez; en la base solo queda su hash.
export async function createReviewLink(ws: Workspace, projectId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = newSecret();
  const expiresAt = addDays(now(), REVIEW.linkDays);
  await tx(async (t) => {
    await lockWorkspace(t, ws.id, "share");
    const p = await lockProject(t, ws.id, projectId, "update"); // serializa la creación de enlaces y las decisiones en curso
    await requireWritable(ws.id, t);
    if (p.archived_at) throw new DomainError("project_archived", 409);
    if (p.is_example) throw new DomainError("example_not_shareable", 409);
    const n = await t.one<{ n: number }>(
      "select count(*)::int n from review_links where project_id = $1 and revoked_at is null and expires_at > $2",
      [projectId, now()],
    );
    if ((n?.n ?? 0) >= REVIEW.maxLinksPerProject) throw new DomainError("too_many_links", 409);
    await t.q("insert into review_links(workspace_id, project_id, token_hash, expires_at) values ($1,$2,$3,$4)", [ws.id, projectId, hash(token), expiresAt]);
  });
  return { token, expiresAt };
}

export async function revokeLink(wsId: string, linkId: string) {
  const r = await db.q("update review_links set revoked_at = coalesce(revoked_at, $3) where id = $1 and workspace_id = $2 returning id", [linkId, wsId, now()]);
  if (!r.length) throw notFound();
}

// Renovar extiende la vigencia (el secreto original no se puede mostrar de nuevo). No revive enlaces revocados.
export async function renewLink(wsId: string, linkId: string) {
  await requireWritable(wsId);
  const r = await db.q(
    "update review_links set expires_at = $3 where id = $1 and workspace_id = $2 and revoked_at is null returning id",
    [linkId, wsId, addDays(now(), REVIEW.linkDays)],
  );
  if (!r.length) throw new DomainError("link_not_renewable", 409);
}

// ───────────── Sesión de revisor ─────────────
// GET /r/<secreto>: valida, crea una sesión restringida y el secreto sale de la URL. No modifica contenido.
export async function openLink(token: string): Promise<{ secret: string; expiresAt: Date } | null> {
  const n = now();
  const link = await db.one<{ id: string; expires_at: Date }>(
    `select l.id, l.expires_at from review_links l join projects p on p.id = l.project_id
      where l.token_hash = $1 and l.revoked_at is null and l.expires_at > $2 and p.archived_at is null`,
    [hash(token), n],
  );
  if (!link) return null;
  const secret = newSecret();
  const sessionEnds = new Date(Math.min(link.expires_at.getTime(), addDays(n, REVIEW.sessionDays).getTime()));
  await db.q("insert into review_sessions(secret_hash, link_id, expires_at) values ($1,$2,$3)", [hash(secret), link.id, sessionEnds]);
  return { secret, expiresAt: sessionEnds };
}

export type RCtx = {
  sessionId: string; displayName: string | null; linkId: string;
  project: { id: string; name: string }; workspace: { id: string; name: string };
  canWrite: boolean; // el propietario conserva acceso vigente
};

// Se comprueba en CADA petición: sesión, enlace (no revocado, vigente), proyecto activo y acceso del propietario.
export async function reviewerContext(secret: string | undefined | null): Promise<RCtx | null> {
  if (!secret || secret.length > 100) return null;
  const n = now();
  const r = await db.one<{ sid: string; display_name: string | null; link_id: string; pid: string; pname: string; wid: string; wname: string }>(
    `select s.id sid, s.display_name, l.id link_id, p.id pid, p.name pname, w.id wid, w.name wname
       from review_sessions s
       join review_links l on l.id = s.link_id
       join projects p on p.id = l.project_id
       join workspaces w on w.id = l.workspace_id
      where s.secret_hash = $1 and s.expires_at > $2 and l.revoked_at is null and l.expires_at > $2 and p.archived_at is null`,
    [hash(secret), n],
  );
  if (!r) return null;
  const access = await loadAccess(r.wid, n);
  return {
    sessionId: r.sid, displayName: r.display_name, linkId: r.link_id,
    project: { id: r.pid, name: r.pname }, workspace: { id: r.wid, name: r.wname }, canWrite: access.writable,
  };
}

export async function setReviewerName(ctx: RCtx, name: unknown) {
  const v = cleanText(name, TEXT.person, "name", { required: true });
  await db.q("update review_sessions set display_name = $2, last_seen_at = $3 where id = $1", [ctx.sessionId, v, now()]);
  return v;
}

// ───────────── Lectura (solo contenido publicado del proyecto compartido) ─────────────
// El título que ve el revisor es el de la versión PUBLICADA vigente. Sin título propio (versión heredada irrecuperable) se
// muestra una indicación neutra: jamás el título de trabajo de la pieza (puede ser el de un borrador privado).
const publicTitle = <T extends { title: string; published_title: string | null }>(r: T): T => ({ ...r, title: publicVersionTitle({ title: r.published_title }) });

export const reviewerPieces = async (ctx: RCtx) =>
  (await db.q<PieceRow & { published_title: string | null }>(
    `select * from (${PIECE_SQL} where p.workspace_id = $1 and p.project_id = $2) x where published_version_id is not null order by created_at`,
    [ctx.workspace.id, ctx.project.id],
  )).map(publicTitle);

export async function reviewerPiece(ctx: RCtx, pieceId: string) {
  // Columnas explícitas: nunca internal_notes, borradores ni datos de facturación. Una sola instantánea.
  return snapshot(async (q) => {
  const row = await q.one<{ id: string; title: string; published_title: string | null; status: string; published_version_id: string; published_no: number }>(
    `select * from (${PIECE_SQL} where p.id = $1 and p.workspace_id = $2 and p.project_id = $3) x where published_version_id is not null`,
    [pieceId, ctx.workspace.id, ctx.project.id],
  );
  if (!row) throw notFound();
  const piece = publicTitle(row);
  // title: el de CADA versión, para que encabezado, imagen, cuerpo y decisión de la versión elegida sean coherentes.
  const versions = await q.q<{ id: string; version_no: number; title: string | null; body: string; alt_text: string; image_object_id: string | null; published_at: Date }>(
      "select id, version_no, title, body, alt_text, image_object_id, published_at from piece_versions where piece_id = $1 and state = 'published' order by version_no desc",
      [pieceId],
    );
  const comments = await q.q<{ id: string; version_id: string; parent_id: string | null; author_kind: "owner" | "reviewer"; author_name: string; body: string; resolved_at: Date | null; created_at: Date }>(
      `select c.id, c.version_id, c.parent_id, c.author_kind, c.author_name, c.body, c.resolved_at, c.created_at
         from comments c join piece_versions v on v.id = c.version_id
        where c.piece_id = $1 and v.state = 'published' order by c.created_at`,
      [pieceId],
    );
  const decisions = await q.q<{ id: number; version_id: string; decision: "approved" | "changes_requested"; reviewer_name: string; created_at: Date }>(
      `select d.id, d.version_id, d.decision, d.reviewer_name, d.created_at
         from decisions d join piece_versions v on v.id = d.version_id where d.piece_id = $1 and v.state = 'published' order by d.id`,
      [pieceId],
    );
  return { piece, versions, comments, decisions };
  });
}

export const reviewerObject = (ctx: RCtx, objectId: string) =>
  db.one<{ storage_key: string; mime: string; bytes: number }>(
    `select o.storage_key, o.mime, o.bytes from storage_objects o
       join piece_versions v on v.image_object_id = o.id and v.state = 'published'
       join pieces p on p.id = v.piece_id
      where o.id = $1 and o.status = 'ready' and p.project_id = $2 and p.workspace_id = $3 limit 1`,
    [objectId, ctx.project.id, ctx.workspace.id],
  );

// ───────────── Escritura (comentar / decidir) ─────────────
// Identidad de envío: la genera el servidor al pintar el formulario (newSubmissionId) y viaja con el envío. El mismo id
// con el mismo contenido es un reintento (idempotente); un id nuevo es una acción nueva (se guarda siempre); el mismo id
// con otro contenido se rechaza (submission_conflict). La unicidad vive en la base: (sesión, id).
export const newSubmissionId = () => randomUUID();

const sha = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest();

// Cadena de bloqueos en el orden común (locks.ts): espacio (share) → proyecto (share) → enlace (share) → pieza (update).
// TODO el permiso se valida DENTRO de la transacción que escribe, después de adquirir los bloqueos: archivar, revocar,
// renovar el acceso o publicar una versión nueva que se confirmen antes se ven aquí; los que llegan después esperan.
async function lockReviewChain(t: Q, ctx: RCtx, pieceId: string) {
  if (!ctx.displayName) throw new DomainError("name_required", 400, "name");
  await lockWorkspace(t, ctx.workspace.id, "share");
  const proj = await lockProject(t, ctx.workspace.id, ctx.project.id, "share").catch(() => { throw new DomainError("link_invalid", 401); });
  if (proj.archived_at) throw new DomainError("link_invalid", 401);
  const live = await t.one(
    `select l.id from review_links l join review_sessions s on s.link_id = l.id
      where s.id = $1 and l.project_id = $3 and s.expires_at > $2 and l.revoked_at is null and l.expires_at > $2 for share of l`,
    [ctx.sessionId, now(), ctx.project.id],
  );
  if (!live) throw new DomainError("link_invalid", 401);
  const access = await loadAccess(ctx.workspace.id, now(), t);
  if (!access.writable) throw new DomainError("access_expired", 403);
  const piece = await t.one("select id from pieces where id = $1 and workspace_id = $2 and project_id = $3 for update", [pieceId, ctx.workspace.id, ctx.project.id]);
  if (!piece) throw notFound();
}

async function currentVersionId(t: Q, pieceId: string) {
  return (await t.one<{ id: string }>("select id from piece_versions where piece_id = $1 and state = 'published' order by version_no desc limit 1", [pieceId]))?.id;
}

// Reclama la identidad de envío. Devuelve "new" (continuar), o "replay" (mismo envío ya registrado).
async function claimSubmission(t: Q, ctx: RCtx, submissionId: unknown, op: "comment" | "decision", versionId: string, payload: unknown): Promise<"new" | "replay"> {
  if (!isUuid(submissionId)) throw new DomainError("submission_required", 400, "submission_id");
  const hash = sha({ op, versionId, payload });
  const ins = await t.one(
    `insert into review_submissions(session_id, submission_id, operation, version_id, payload_hash) values ($1,$2,$3,$4,$5)
     on conflict (session_id, submission_id) do nothing returning submission_id`,
    [ctx.sessionId, submissionId.toLowerCase(), op, versionId, hash],
  );
  if (ins) return "new";
  const prev = await t.one<{ operation: string; version_id: string; same: boolean }>(
    "select operation, version_id, (payload_hash = $3) same from review_submissions where session_id = $1 and submission_id = $2",
    [ctx.sessionId, submissionId.toLowerCase(), hash],
  );
  if (!prev || prev.operation !== op || prev.version_id !== versionId || !prev.same) throw new DomainError("submission_conflict", 409);
  return "replay";
}

export type SubmitResult = { outcome: "recorded" | "replayed" };

export async function reviewerComment(ctx: RCtx, pieceId: string, versionId: string, body: unknown, submissionId: unknown): Promise<SubmitResult> {
  const text = cleanText(body, TEXT.comment, "body", { required: true, multiline: true });
  return tx(async (t) => {
    await lockReviewChain(t, ctx, pieceId);
    if ((await claimSubmission(t, ctx, submissionId, "comment", versionId, { text })) === "replay") return { outcome: "replayed" as const };
    if ((await currentVersionId(t, pieceId)) !== versionId) throw new DomainError("stale_version", 409);
    const c = await t.one<{ id: string }>(
      "insert into comments(workspace_id, piece_id, version_id, author_kind, author_name, review_session_id, body) values ($1,$2,$3,'reviewer',$4,$5,$6) returning id",
      [ctx.workspace.id, pieceId, versionId, ctx.displayName, ctx.sessionId, text],
    );
    await t.q("update review_submissions set comment_id = $3 where session_id = $1 and submission_id = $2", [ctx.sessionId, String(submissionId).toLowerCase(), c!.id]);
    await track(ctx.workspace.id, "first_review", t);
    return { outcome: "recorded" as const };
  });
}

// "Solicitar cambios" exige comentario. Comentario, decisión e identidad de envío se confirman juntos o no se confirma nada.
export async function reviewerDecide(ctx: RCtx, pieceId: string, versionId: string, decision: unknown, comment: unknown, submissionId: unknown): Promise<SubmitResult> {
  if (decision !== "approved" && decision !== "changes_requested") throw new DomainError("invalid_input", 400, "decision");
  // El comentario es obligatorio para solicitar cambios y OPCIONAL al aprobar: si el cliente lo escribe, se guarda
  // (y cuenta en la identidad del envío: el mismo id con otro texto es un conflicto).
  const text = cleanText(comment, TEXT.comment, "comment", { multiline: true }) || null;
  if (decision === "changes_requested" && !text) throw new DomainError("comment_required", 400, "comment");
  return tx(async (t) => {
    await lockReviewChain(t, ctx, pieceId);
    if ((await claimSubmission(t, ctx, submissionId, "decision", versionId, { decision, text })) === "replay") return { outcome: "replayed" as const };
    if ((await currentVersionId(t, pieceId)) !== versionId) throw new DomainError("stale_version", 409);
    let commentId: string | null = null;
    if (text) {
      const c = await t.one<{ id: string }>(
        "insert into comments(workspace_id, piece_id, version_id, author_kind, author_name, review_session_id, body) values ($1,$2,$3,'reviewer',$4,$5,$6) returning id",
        [ctx.workspace.id, pieceId, versionId, ctx.displayName, ctx.sessionId, text],
      );
      commentId = c!.id;
    }
    const d = await t.one<{ id: number }>(
      "insert into decisions(workspace_id, piece_id, version_id, decision, reviewer_name, review_session_id, comment_id) values ($1,$2,$3,$4,$5,$6,$7) returning id",
      [ctx.workspace.id, pieceId, versionId, decision, ctx.displayName, ctx.sessionId, commentId],
    );
    await t.q("update review_submissions set decision_id = $3, comment_id = $4 where session_id = $1 and submission_id = $2", [ctx.sessionId, String(submissionId).toLowerCase(), d!.id, commentId]);
    await track(ctx.workspace.id, "first_review", t);
    return { outcome: "recorded" as const };
  });
}
