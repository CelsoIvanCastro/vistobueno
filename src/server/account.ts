import { TEXT } from "@/lib/limits";
import { now } from "./clock";
import { business } from "./business";
import { db, snapshot, tx } from "./db";
import { processDeletions, setDeleteReason } from "./files";
import { lockWorkspace } from "./locks";
import { sendMail } from "./mail";
import { logSecurity } from "./security";
import { cleanText } from "./validate";
import { loadAccess, type Workspace } from "./workspace";

// Exportación legible en JSON (metadatos, textos, versiones, comentarios, decisiones). Los archivos se
// descargan uno a uno por /api/files/<id> con autorización: no se arma un ZIP en memoria.
export async function exportWorkspace(ws: Workspace, baseUrl: string) {
  // UNA instantánea (repeatable read) para todo el contenido: un borrado o una publicación a mitad de la lectura no puede
  // producir un JSON que no corresponde a ningún estado real (p. ej. la pieza sin sus versiones). Consultas en serie:
  // un mismo cliente de pg no admite consultas simultáneas.
  const { access, projects, pieces, versions, comments, decisions, links, orders, tickets, refunds } = await snapshot(async (q) => ({
    access: await loadAccess(ws.id, now(), q),
    projects: await q.q("select id, name, is_example, archived_at, created_at from projects where workspace_id = $1 order by created_at", [ws.id]),
    pieces: await q.q("select id, project_id, title, internal_notes, created_at from pieces where workspace_id = $1 order by created_at", [ws.id]),
    versions: await q.q(
      `select v.id, v.piece_id, v.version_no, v.state, v.title, v.body, v.alt_text, v.published_at, v.created_at, v.image_object_id,
              o.mime, o.bytes, o.width, o.height
         from piece_versions v left join storage_objects o on o.id = v.image_object_id where v.workspace_id = $1 order by v.piece_id, v.version_no`,
      [ws.id],
    ),
    comments: await q.q("select id, piece_id, version_id, parent_id, author_kind, author_name, body, resolved_at, created_at from comments where workspace_id = $1 order by created_at", [ws.id]),
    decisions: await q.q("select id, piece_id, version_id, decision, reviewer_name, created_at from decisions where workspace_id = $1 order by id", [ws.id]),
    links: await q.q("select id, project_id, created_at, expires_at, revoked_at from review_links where workspace_id = $1 order by created_at", [ws.id]),
    orders: await q.q("select id, amount_cents, currency, status, environment, created_at from orders where workspace_id = $1 order by created_at", [ws.id]),
    tickets: await q.q("select ref, subject, body, status, created_at from support_tickets where workspace_id = $1 order by created_at", [ws.id]),
    refunds: await q.q("select ref, order_id, reason, status, created_at from refund_requests where workspace_id = $1 order by created_at", [ws.id]),
  }));
  const files = (versions as { image_object_id: string | null; mime: string; bytes: number }[])
    .filter((v) => v.image_object_id)
    .map((v) => ({ id: v.image_object_id, mime: v.mime, bytes: v.bytes, download: `${baseUrl}/api/files/${v.image_object_id}` }));
  return {
    exportedAt: now().toISOString(),
    nota: "Fechas en UTC. Los archivos de imagen se descargan desde las direcciones de 'archivos' con tu sesión iniciada.",
    espacio: { nombre: ws.name, creado: ws.created_at, almacenamientoBytes: ws.storage_bytes },
    acceso: { nivel: access.tier, pruebaTermina: access.trialEndsAt, pagadoTermina: access.paidEndsAt, lecturaYExportacionHasta: access.graceEndsAt },
    proyectos: projects, piezas: pieces, versiones: versions, comentarios: comments, decisiones: decisions,
    enlaces: links, ordenes: orders, solicitudesDeSoporte: tickets, solicitudesDeReembolso: refunds, archivos: [...new Map(files.map((f) => [f.id, f])).values()],
  };
}

// Eliminación de cuenta (el llamador ya verificó la contraseña). Revoca sesiones y enlaces, borra contenido y da de baja
// los archivos: cada baja deja una tarea persistida en la cola de eliminación (sobrevive al borrado de la cuenta) que se
// reintenta hasta confirmar. Se conservan órdenes/pagos por obligaciones contables (sin enlace al espacio); plazo por definir.
export async function deleteAccount(userId: string) {
  const del = await tx(async (t) => {
    // 1.º el bloqueo EXCLUSIVO del usuario: es el bloqueo común con el encolado de correo (mail.ts, compartido). Si un
    // encolado está en curso, esperamos a que se confirme; si el borrado gana, deja su marca y el encolado la ve y no encola.
    await t.q("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`mailuser:${userId}`]);
    await t.q("insert into deleted_user_ids(user_id) values ($1) on conflict do nothing", [userId]);
    const u = await t.one<{ email: string }>('select email from "user" where id = $1', [userId]);
    const ws = await t.one<{ id: string }>("select id from workspaces where owner_user_id = $1", [userId]);
    if (ws) await lockWorkspace(t, ws.id, "update");
    // Correos de ESTE usuario (por su identidad, no por la dirección) pendientes o en envío: se cancelan y su cuerpo (con el
    // enlace) se borra. Ya con el bloqueo, vemos todo encolado confirmado antes. Un envío YA reclamado por el worker se vuelve
    // a comprobar por usuario justo antes de enviar (mail.ts); uno ya entregado al proveedor no se puede retirar.
    // (Filas heredadas sin user_id: se cancelan por dirección.)
    if (u) {
      await t.q(
        `update outbound_mail set state = 'expired', body = null, last_error = 'account_deleted', lease_until = null, updated_at = now()
          where state in ('pending', 'sending') and (user_id = $1 or (user_id is null and to_email = lower($2)))`,
        [userId, u.email],
      );
    }
    const rec = await t.one<{ id: string }>("insert into account_deletions default values returning id");
    if (ws) {
      await setDeleteReason(t, "account_deleted");
      await t.q("delete from workspaces where id = $1", [ws.id]); // cascada: proyectos, piezas, versiones, comentarios, decisiones, enlaces, sesiones de revisor, periodos
      await t.q("delete from storage_objects where workspace_id = $1", [ws.id]); // cada baja deja su tarea de borrado
    }
    await t.q('delete from "user" where id = $1', [userId]); // cascada: sesiones, cuentas, consentimientos
    await t.q("update account_deletions set content_deleted_at = $2 where id = $1", [rec!.id, now()]);
    return { id: rec!.id, wsId: ws?.id ?? null };
  });
  const r = del.wsId ? await processDeletions({ wsId: del.wsId }) : { done: 0, failed: 0, permanentlyFailed: 0, claimed: 0 };
  const left = del.wsId ? (await db.one<{ n: number }>("select (select count(*) from storage_deletions where workspace_id = $1) + (select count(*) from storage_objects where workspace_id = $1) as n", [del.wsId]))?.n ?? 0 : 0;
  if (Number(left) === 0) await db.q("update account_deletions set files_deleted_at = $2 where id = $1", [del.id, now()]);
  await logSecurity("account_deleted", { detail: { files_failed: r.failed, files_left: Number(left) } });
  return { filesLeft: Number(left) };
}

export async function createTicket(ws: Workspace, subject: unknown, body: unknown) {
  const s = cleanText(subject, TEXT.subject, "subject", { required: true });
  const b = cleanText(body, TEXT.ticket, "body", { required: true, multiline: true });
  const t = await db.one<{ id: string; ref: string }>("insert into support_tickets(workspace_id, subject, body) values ($1,$2,$3) returning id, ref", [ws.id, s, b]);
  // El registro siempre se guarda; el aviso por correo es aparte y su resultado se informa tal cual.
  const to = business().contactEmail;
  let mail: "stored" | "sent" | "failed" = "stored";
  if (to) {
    const r = await sendMail({ to, subject: `[${t!.ref}] ${s}`, text: `Espacio: ${ws.id}\n\n${b}` });
    mail = r.status === "sent" ? "sent" : "failed";
    await db.q("update support_tickets set mail_status = $2 where id = $1", [t!.id, mail]);
  }
  return { ref: t!.ref, mail };
}

export const listTickets = (wsId: string) =>
  db.q<{ ref: string; subject: string; status: string; mail_status: string; created_at: Date }>(
    "select ref, subject, status, mail_status, created_at from support_tickets where workspace_id = $1 order by created_at desc limit 50",
    [wsId],
  );

