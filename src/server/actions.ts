import { TEXT } from "@/lib/limits";
import { deleteAccount, createTicket } from "./account";
import { getAuth } from "./auth";
import { createOrder, reconcileOwnOrder, requestRefund } from "./billing";
import { DomainError } from "./errors";
import { type Body, cookie } from "./http";
import { createPiece, deletePiece, discardDraft, ownerComment, publishDraft, resolveComment, saveDraft } from "./pieces";
import { createExampleProject, createProject, deleteProject, renameProject, setArchived } from "./projects";
import { createReviewLink, renewLink, revokeLink } from "./review";
import { logSecurity } from "./security";
import type { Owner } from "./session";
import { cleanText, uuid } from "./validate";
import { renameWorkspace } from "./workspace";

type Ctx = { owner: Owner; body: Body; headers: Headers; ip: string; cid: string | null };
type Result = { next?: string; ok?: string; params?: Record<string, string>; cookies?: string[]; redirectUrl?: string };
type Action = { limit?: [windowSec: number, max: number]; run: (c: Ctx) => Promise<Result> };

const need = (v: string | undefined) => v ?? "";
const proj = (id: string) => `/app/proyectos/${id}`;
const piece = (id: string) => `/app/piezas/${id}`;

// Todas las mutaciones del propietario pasan por aquí: sesión, límite de frecuencia y validación de pertenencia
// (cada función de dominio filtra por el espacio del propietario). El navegador nunca envía plan, cuota ni rol.
export const ACTIONS: Record<string, Action> = {
  "workspace.rename": {
    async run({ owner, body }) {
      await renameWorkspace(owner.ws.id, cleanText(body.s("name"), TEXT.workspace, "name", { required: true }));
      return { next: "/app/cuenta", ok: "workspace_renamed" };
    },
  },
  "project.create": {
    async run({ owner, body }) {
      const id = await createProject(owner.ws, cleanText(body.s("name"), TEXT.projectName, "name", { required: true }));
      return { next: proj(id), ok: "project_created" };
    },
  },
  "project.rename": {
    async run({ owner, body }) {
      const id = uuid(body.s("id"));
      await renameProject(owner.ws.id, id, cleanText(body.s("name"), TEXT.projectName, "name", { required: true }));
      return { next: proj(id), ok: "project_renamed" };
    },
  },
  "project.archive": { async run({ owner, body }) { const id = uuid(body.s("id")); await setArchived(owner.ws.id, id, true); return { next: proj(id), ok: "project_archived" }; } },
  "project.unarchive": { async run({ owner, body }) { const id = uuid(body.s("id")); await setArchived(owner.ws.id, id, false); return { next: proj(id), ok: "project_reactivated" }; } },
  "project.delete": {
    async run({ owner, body }) {
      await deleteProject(owner.ws.id, uuid(body.s("id")), need(body.s("confirm")).trim());
      return { next: "/app", ok: "project_deleted" };
    },
  },
  "project.example": {
    async run({ owner }) {
      return { next: proj(await createExampleProject(owner.ws)), ok: "example_created" };
    },
  },
  "piece.create": {
    limit: [3600, 300],
    async run({ owner, body }) {
      const id = await createPiece(owner.ws, uuid(body.s("project_id")), {
        title: body.s("title"), body: body.s("body"), alt: body.s("alt"), notes: body.s("notes"), file: await body.file("image"),
      });
      return { next: piece(id), ok: "piece_created" };
    },
  },
  "piece.save": {
    limit: [3600, 300],
    async run({ owner, body }) {
      const id = uuid(body.s("piece_id"));
      const act = body.s("image_action");
      const file = await body.file("image");
      // Si se eligió un archivo, reemplaza a la imagen actual (salvo que se pida quitarla).
      const image = act === "remove" ? "remove" : file || act === "replace" ? "replace" : "keep";
      const r = await saveDraft(owner.ws, id, {
        title: body.s("title"), body: body.s("body"), alt: body.s("alt"), notes: body.s("notes"), image, file,
      });
      return { next: piece(id), ok: r.createdNew ? "version_created" : "piece_saved" };
    },
  },
  "piece.publish": { async run({ owner, body }) { const id = uuid(body.s("piece_id")); await publishDraft(owner.ws.id, id); return { next: piece(id), ok: "published" }; } },
  "piece.discard": { async run({ owner, body }) { const id = uuid(body.s("piece_id")); await discardDraft(owner.ws.id, id); return { next: piece(id), ok: "discarded" }; } },
  "piece.delete": {
    async run({ owner, body }) {
      if (body.s("confirm") !== "on" && body.s("confirm") !== "yes") throw new DomainError("confirm_mismatch", 400, "confirm");
      await deletePiece(owner.ws.id, uuid(body.s("piece_id")));
      return { next: proj(uuid(body.s("project_id"))), ok: "piece_deleted" };
    },
  },
  "comment.reply": {
    limit: [60, 30],
    async run({ owner, body }) {
      const pid = uuid(body.s("piece_id"));
      await ownerComment(owner.ws, pid, uuid(body.s("version_id")), body.s("body"), body.s("parent_id") ? uuid(body.s("parent_id")) : null);
      return { next: piece(pid), ok: "commented" };
    },
  },
  "comment.resolve": {
    async run({ owner, body }) {
      const resolved = body.s("resolved") !== "0";
      await resolveComment(owner.ws.id, uuid(body.s("comment_id")), resolved);
      return { next: piece(uuid(body.s("piece_id"))), ok: resolved ? "resolved" : "reopened" };
    },
  },
  "link.create": {
    limit: [3600, 30],
    async run({ owner, body }) {
      const pid = uuid(body.s("project_id"));
      const l = await createReviewLink(owner.ws, pid);
      // El secreto se muestra una sola vez: cookie HttpOnly de 2 minutos limitada a la página del proyecto.
      return { next: proj(pid), cookies: [cookie("vb_flash_link", l.token, { path: proj(pid), maxAge: 120 })] };
    },
  },
  "link.revoke": {
    async run({ owner, body, ip, cid }) {
      const id = uuid(body.s("link_id"));
      await revokeLink(owner.ws.id, id);
      await logSecurity("review_link_revoked", { userId: owner.user.id, ip, correlationId: cid, detail: { link: id } });
      return { next: proj(uuid(body.s("project_id"))), ok: "link_revoked" };
    },
  },
  "link.renew": { async run({ owner, body }) { await renewLink(owner.ws.id, uuid(body.s("link_id"))); return { next: proj(uuid(body.s("project_id"))), ok: "link_renewed" }; } },
  "billing.checkout": {
    limit: [3600, 10],
    async run({ owner }) {
      const o = await createOrder(owner.ws, owner.user.id);
      return { redirectUrl: o.url };
    },
  },
  "billing.reconcile": {
    // el tope (30/h por espacio) está en reconcileOwnOrder: lo comparte con la visita de retorno del pago
    async run({ owner, body }) {
      await reconcileOwnOrder(owner.ws.id, uuid(body.s("order_id")));
      return { next: "/app/cuenta", ok: "reconciled" };
    },
  },
  "billing.refund": {
    limit: [3600, 5],
    async run({ owner, body }) {
      await requestRefund(owner.ws.id, uuid(body.s("order_id")), body.s("reason"));
      return { next: "/app/cuenta", ok: "refund_requested" };
    },
  },
  "support.create": {
    limit: [3600, 5],
    async run({ owner, body }) {
      const t = await createTicket(owner.ws, body.s("subject"), body.s("body"));
      return { next: "/app/soporte", ok: "ticket_stored", params: { ref: t.ref, mail: t.mail } };
    },
  },
  // Reautenticación con contraseña + confirmación escrita. La verificación usa el proveedor de autenticación.
  "account.delete": {
    limit: [3600, 5],
    async run({ owner, body, headers, ip, cid }) {
      if (need(body.s("confirm")).trim().toUpperCase() !== "ELIMINAR") throw new DomainError("confirm_mismatch", 400, "confirm");
      try {
        await getAuth().api.verifyPassword({ body: { password: need(body.s("password")) }, headers });
      } catch {
        await logSecurity("account_delete_bad_password", { userId: owner.user.id, ip, correlationId: cid });
        throw new DomainError("bad_password", 400, "password");
      }
      await deleteAccount(owner.user.id);
      const expire = (n: string) => `${n}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`;
      return { next: "/", params: { cuenta: "eliminada" }, cookies: [expire("vb.session_token"), expire("__Secure-vb.session_token")] };
    },
  },
};
