import { afterAll, describe, expect, it } from "vitest";
import { exportWorkspace } from "@/server/account";
import { reconcileOrder, requestRefund } from "@/server/billing";
import { closePool, db } from "@/server/db";
import { ownerObject } from "@/server/files";
import { createPiece, deletePiece, discardDraft, getPieceDetail, ownerComment, publishDraft, resolveComment, saveDraft } from "@/server/pieces";
import { deleteProject, getProject, renameProject, setArchived } from "@/server/projects";
import { createReviewLink, listLinks, renewLink, revokeLink } from "@/server/review";
import { file, makeOwner, png, sql } from "./helpers";
import { createProject } from "@/server/projects";

afterAll(closePool);

// Dos propietarios: A intenta leer, modificar, exportar, borrar y descargar lo de B, también cambiando ids.
describe("aislamiento entre cuentas (dominio, PostgreSQL real)", () => {
  it("A no puede tocar nada de B", async () => {
    const A = await makeOwner("a");
    const B = await makeOwner("b");
    const pb = await createProject(B.ws, "Proyecto secreto de B");
    const pieceB = await createPiece(B.ws, pb, { title: "Pieza de B", body: "contenido confidencial de B", alt: "", notes: "nota interna de B", file: file(await png(), "b.png", "image/png") });
    await publishDraft(B.ws.id, pieceB);
    const detB = await getPieceDetail(B.ws.id, pieceB);
    const verB = detB.versions[0];
    const commentB = await ownerComment(B.ws, pieceB, verB.id, "comentario de B");
    const link = await createReviewLink(B.ws, pb);
    const [linkB] = await listLinks(B.ws.id, pb);
    const order = (await db.one<{ id: string }>("insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, status) values ($1,$2,24900,'MXN',30,'test','approved') returning id", [B.ws.id, B.userId]))!;
    await createProject(A.ws, "Proyecto de A");

    const nf = { code: "not_found" };
    await expect(getProject(A.ws.id, pb)).rejects.toMatchObject(nf);
    await expect(renameProject(A.ws.id, pb, "Hackeado")).rejects.toMatchObject(nf);
    await expect(setArchived(A.ws.id, pb, true)).rejects.toMatchObject(nf);
    await expect(deleteProject(A.ws.id, pb, "Proyecto secreto de B")).rejects.toMatchObject(nf);
    await expect(getPieceDetail(A.ws.id, pieceB)).rejects.toMatchObject(nf);
    await expect(saveDraft(A.ws, pieceB, { body: "x", alt: "", image: "keep" })).rejects.toMatchObject(nf);
    await expect(publishDraft(A.ws.id, pieceB)).rejects.toMatchObject(nf);
    await expect(discardDraft(A.ws.id, pieceB)).rejects.toMatchObject(nf);
    await expect(deletePiece(A.ws.id, pieceB)).rejects.toMatchObject(nf);
    await expect(ownerComment(A.ws, pieceB, verB.id, "intruso")).rejects.toMatchObject(nf);
    await expect(resolveComment(A.ws.id, commentB, true)).rejects.toMatchObject(nf);
    await expect(createReviewLink(A.ws, pb)).rejects.toMatchObject(nf);
    await expect(revokeLink(A.ws.id, linkB.id)).rejects.toMatchObject(nf);
    await expect(renewLink(A.ws.id, linkB.id)).rejects.toMatchObject({ code: "link_not_renewable" });
    expect(await listLinks(A.ws.id, pb)).toEqual([]);
    expect(await ownerObject(A.ws.id, verB.image_object_id!)).toBeUndefined();
    await expect(reconcileOrder(A.ws.id, order.id)).rejects.toMatchObject(nf);
    await expect(requestRefund(A.ws.id, order.id, "quiero el dinero de B")).rejects.toMatchObject(nf);

    // Nada cambió en B
    expect((await getProject(B.ws.id, pb)).name).toBe("Proyecto secreto de B");
    expect((await sql("select revoked_at from review_links where id = $1", [linkB.id]))[0].revoked_at).toBeNull();
    // El export de A no contiene ningún dato de B
    const exp = JSON.stringify(await exportWorkspace(A.ws, "http://localhost"));
    for (const secret of [pb, pieceB, "contenido confidencial de B", "nota interna de B", "comentario de B", order.id, verB.image_object_id!, B.ws.id]) {
      expect(exp).not.toContain(secret);
    }
    expect(link.token).toBeTruthy();
  });
});
