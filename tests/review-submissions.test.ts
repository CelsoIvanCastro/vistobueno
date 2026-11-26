import { afterAll, describe, expect, it } from "vitest";
import { closePool, db } from "@/server/db";
import { getPieceDetail, publishDraft, saveDraft } from "@/server/pieces";
import { reviewerComment, reviewerDecide } from "@/server/review";
import { reviewFixture, reviewerSession } from "./fixtures";
import { sid, sql } from "./helpers";

afterAll(closePool);

describe("R3 · identidad de envío: reintento ≠ acción nueva", () => {
  it("escenario original: dos solicitudes de cambios de la misma persona sobreviven, con su comentario y en orden", async () => {
    const x = await reviewFixture();
    await reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Cambiar el color", sid());
    const second = await reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "También corregir el teléfono", sid());
    expect(second.outcome).toBe("recorded");
    const d = await getPieceDetail(x.ws.id, x.piece);
    expect(d.decisions.map((r) => r.decision)).toEqual(["changes_requested", "changes_requested"]);
    expect(d.comments.map((c) => c.body)).toEqual(["Cambiar el color", "También corregir el teléfono"]);
    expect(d.piece.status).toBe("changes_requested");
    expect(d.piece.decision_by).toBe("Ana");
  });

  it("reintentar el MISMO envío no duplica (decisión y comentario) ni cambia el resultado; dos reintentos concurrentes dan un único registro", async () => {
    const x = await reviewFixture();
    const id = sid();
    const first = await reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Ajustar logo", id);
    const retry = await reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Ajustar logo", id);
    expect([first.outcome, retry.outcome]).toEqual(["recorded", "replayed"]);
    const id2 = sid();
    const rs = await Promise.all([1, 2, 3, 4].map(() => reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, id2)));
    expect(rs.filter((r) => r.outcome === "recorded")).toHaveLength(1);
    const d = await getPieceDetail(x.ws.id, x.piece);
    expect(d.decisions).toHaveLength(2);
    expect(d.comments).toHaveLength(1);
    // lo mismo para comentarios
    const cid = sid();
    const cs = await Promise.all([1, 2, 3].map(() => reviewerComment(x.ctx, x.piece, x.v1, "Un comentario", cid)));
    expect(cs.filter((r) => r.outcome === "recorded")).toHaveLength(1);
    expect((await getPieceDetail(x.ws.id, x.piece)).comments).toHaveLength(2);
  });

  it("el mismo identificador con contenido distinto se rechaza (conflicto) y nada del segundo texto se guarda; también entre operaciones", async () => {
    const x = await reviewFixture();
    const id = sid();
    await reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Texto A", id);
    await expect(reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Texto B", id)).rejects.toMatchObject({ code: "submission_conflict", status: 409 });
    await expect(reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, id)).rejects.toMatchObject({ code: "submission_conflict" });
    await expect(reviewerComment(x.ctx, x.piece, x.v1, "Texto A", id)).rejects.toMatchObject({ code: "submission_conflict" }); // otra operación
    const d = await getPieceDetail(x.ws.id, x.piece);
    expect(d.comments.map((c) => c.body)).toEqual(["Texto A"]);
    expect(d.decisions).toHaveLength(1);
  });

  it("la identidad no sustituye la autorización ni permite decidir sobre otra versión", async () => {
    const x = await reviewFixture();
    const id = sid();
    await reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, id);
    await saveDraft(x.ws, x.piece, { body: "Texto v2", alt: "", image: "keep" });
    await publishDraft(x.ws.id, x.piece);
    const v2 = (await getPieceDetail(x.ws.id, x.piece)).piece.published_version_id!;
    // reintento de transporte del envío original (v1) después de publicar v2: idempotente, no "obsoleto"
    expect((await reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, id)).outcome).toBe("replayed");
    // reutilizar ese id para otra versión: conflicto (no se aprueba la v2 por accidente)
    await expect(reviewerDecide(x.ctx, x.piece, v2, "approved", undefined, id)).rejects.toMatchObject({ code: "submission_conflict" });
    // una acción NUEVA sobre la versión obsoleta sigue rechazándose
    await expect(reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid())).rejects.toMatchObject({ code: "stale_version" });
    await expect(reviewerComment(x.ctx, x.piece, x.v1, "tarde", sid())).rejects.toMatchObject({ code: "stale_version" });
    expect((await getPieceDetail(x.ws.id, x.piece)).decisions).toHaveLength(1);
    // y la v2 se aprueba con un envío nuevo
    await reviewerDecide(x.ctx, x.piece, v2, "approved", undefined, sid());
    expect((await getPieceDetail(x.ws.id, x.piece)).piece.status).toBe("approved");
  });

  it("acciones nuevas de la misma persona conservan historial y la decisión vigente sigue la regla existente; el alcance es la sesión", async () => {
    const x = await reviewFixture("Ana");
    await reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid());
    await reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Mejor no", sid());
    await reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid()); // aprobar otra vez es una acción nueva legítima
    const d = await getPieceDetail(x.ws.id, x.piece);
    expect(d.decisions.map((r) => r.decision)).toEqual(["approved", "changes_requested", "approved"]);
    expect(d.piece.status).toBe("approved");
    // otra sesión puede reutilizar el mismo valor sin colisionar (la clave es (sesión, id))
    const other = await reviewerSession(x.link.token, "Beto");
    const shared = sid();
    expect((await reviewerComment(x.ctx, x.piece, x.v1, "de Ana", shared)).outcome).toBe("recorded");
    expect((await reviewerComment(other, x.piece, x.v1, "de Beto", shared)).outcome).toBe("recorded");
  });

  it("comentario, decisión e identidad se confirman juntos y quedan enlazados; sin identidad válida no se escribe nada", async () => {
    const x = await reviewFixture();
    await reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Con comentario", sid());
    const row = (await sql("select decision_id, comment_id, operation from review_submissions where session_id = $1", [x.ctx.sessionId]))[0];
    expect(row.operation).toBe("decision");
    expect(row.decision_id).not.toBeNull();
    expect(row.comment_id).not.toBeNull();
    await expect(reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, undefined)).rejects.toMatchObject({ code: "submission_required", status: 400 });
    await expect(reviewerComment(x.ctx, x.piece, x.v1, "x", "no-es-uuid")).rejects.toMatchObject({ code: "submission_required" });
    expect((await getPieceDetail(x.ws.id, x.piece)).decisions).toHaveLength(1);
    // la unicidad vive en la base (no solo en el código)
    await expect(db.q("insert into review_submissions(session_id, submission_id, operation, version_id, payload_hash) select session_id, submission_id, operation, version_id, payload_hash from review_submissions")).rejects.toMatchObject({ code: "23505" });
    // el historial de envíos no se puede reescribir con borrados desde la aplicación
    await expect(db.q("delete from review_submissions")).rejects.toThrow(/permission denied/);
  });
});

describe("F03 · aprobar con comentario opcional", () => {
  it("el comentario escrito al aprobar se guarda con la decisión, es visible al propietario y no se duplica en un reintento", async () => {
    const x = await reviewFixture();
    const id = sid();
    const r1 = await reviewerDecide(x.ctx, x.piece, x.v1, "approved", "APROBADO: usar el viernes, no antes.", id);
    const r2 = await reviewerDecide(x.ctx, x.piece, x.v1, "approved", "APROBADO: usar el viernes, no antes.", id); // reintento exacto
    expect([r1.outcome, r2.outcome]).toEqual(["recorded", "replayed"]);
    const d = await getPieceDetail(x.ws.id, x.piece);
    expect(d.decisions.map((r) => r.decision)).toEqual(["approved"]);
    expect(d.comments.map((c) => c.body)).toEqual(["APROBADO: usar el viernes, no antes."]);
    const row = (await sql("select d.comment_id, c.body from decisions d join comments c on c.id = d.comment_id where d.piece_id = $1", [x.piece]))[0];
    expect(row.body).toBe("APROBADO: usar el viernes, no antes."); // la decisión apunta a su comentario
    expect(d.piece.status).toBe("approved");
  });

  it("aprobar SIN comentario sigue siendo válido; el mismo id con otro texto es un conflicto y no cambia lo guardado; solicitar cambios sigue exigiéndolo", async () => {
    const x = await reviewFixture();
    const id = sid();
    expect((await reviewerDecide(x.ctx, x.piece, x.v1, "approved", "   ", id)).outcome).toBe("recorded"); // solo espacios = sin comentario
    expect((await getPieceDetail(x.ws.id, x.piece)).comments).toHaveLength(0);
    await expect(reviewerDecide(x.ctx, x.piece, x.v1, "approved", "Ahora sí con texto", id)).rejects.toMatchObject({ code: "submission_conflict" });
    expect((await getPieceDetail(x.ws.id, x.piece)).comments).toHaveLength(0);
    await expect(reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "", sid())).rejects.toMatchObject({ code: "comment_required" });
  });
});
