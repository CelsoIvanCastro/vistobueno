import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closePool } from "@/server/db";
import { getPieceDetail, ownerComment, publishDraft, saveDraft } from "@/server/pieces";
import { setArchived } from "@/server/projects";
import { reviewerComment, reviewerDecide } from "@/server/review";
import { reviewFixture } from "./fixtures";
import { admin, sid, sql, waitBlocked } from "./helpers";

afterAll(closePool);

// Retiene un bloqueo en una conexión aparte hasta que se libere; permite escenarios con orden de confirmación controlado.
const open: Array<() => Promise<void>> = [];
// Si una prueba falla con la retención abierta, se revierte para no dejar sesiones colgadas.
afterEach(async () => { for (const f of open.splice(0)) await f().catch(() => {}); });
async function hold(statement: string, params: unknown[]) {
  const c = admin();
  await c.connect();
  await c.query("begin");
  await c.query(statement, params);
  let done = false;
  open.push(async () => { if (!done) { done = true; await c.query("rollback"); await c.end(); } });
  return { commit: async () => { done = true; await c.query("commit"); await c.end(); } };
}
const decisions = async (pieceId: string) => (await sql("select count(*)::int n from decisions where piece_id = $1", [pieceId]))[0].n as number;
const isArchived = async (id: string) => (await sql("select archived_at is not null a from projects where id = $1", [id]))[0].a as boolean;

describe("R4 · archivar vs decidir/comentar (orden común de bloqueos, dos conexiones PostgreSQL)", () => {
  it("decisión en curso (esperando la pieza) y archivo que llega después: la decisión se confirma ANTES del archivo y es historial válido", async () => {
    const x = await reviewFixture();
    const lock = await hold("select id from pieces where id = $1 for update", [x.piece]); // la pieza está ocupada
    const decide = reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid());
    await waitBlocked(1, "%from pieces%"); // la decisión ya tomó el proyecto y espera la pieza
    const archive = setArchived(x.ws.id, x.project, true); // el archivo debe esperar a la decisión (bloqueo del proyecto)
    await waitBlocked(1, "%from projects%"); // la decisión espera la pieza; el archivo espera el proyecto
    expect(await isArchived(x.project)).toBe(false); // el archivo todavía no se confirmó
    await lock.commit();
    expect(await decide).toEqual({ outcome: "recorded" });
    await archive;
    expect(await isArchived(x.project)).toBe(true);
    expect(await decisions(x.piece)).toBe(1); // historial conservado
  });

  it("archivo confirmado primero: la decisión/comentario/solicitud de cambios posteriores se rechazan y no escriben nada", async () => {
    const x = await reviewFixture();
    const lock = await hold("update projects set archived_at = now() where id = $1", [x.project]); // archivo en curso (sin confirmar)
    const decide = reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid()).catch((e) => e);
    const change = reviewerDecide(x.ctx, x.piece, x.v1, "changes_requested", "Cambiar algo", sid()).catch((e) => e);
    const comment = reviewerComment(x.ctx, x.piece, x.v1, "Comentario", sid()).catch((e) => e);
    await waitBlocked(3, "%from projects%");
    await lock.commit(); // gana el archivo
    for (const r of await Promise.all([decide, change, comment])) expect(r).toMatchObject({ code: "link_invalid" });
    const d = await getPieceDetail(x.ws.id, x.piece);
    expect(d.decisions).toHaveLength(0);
    expect(d.comments).toHaveLength(0); // la solicitud de cambios tampoco dejó su comentario: todo-o-nada
    expect((await sql("select count(*)::int n from review_submissions where session_id = $1", [x.ctx.sessionId]))[0].n).toBe(0);
  });

  it("comentario del revisor en curso y archivo posterior: el comentario válido se conserva; el archivo espera", async () => {
    const x = await reviewFixture();
    const lock = await hold("select id from pieces where id = $1 for update", [x.piece]);
    const comment = reviewerComment(x.ctx, x.piece, x.v1, "Antes del archivo", sid());
    await waitBlocked(1, "%from pieces%");
    const archive = setArchived(x.ws.id, x.project, true);
    await waitBlocked(1, "%from projects%");
    await lock.commit();
    expect((await comment).outcome).toBe("recorded");
    await archive;
    expect((await getPieceDetail(x.ws.id, x.piece)).comments.map((c) => c.body)).toEqual(["Antes del archivo"]);
  });

  it("la respuesta del propietario sigue el mismo permiso: no se escribe en un proyecto ya archivado", async () => {
    const x = await reviewFixture();
    await reviewerComment(x.ctx, x.piece, x.v1, "Pregunta", sid());
    const parent = (await getPieceDetail(x.ws.id, x.piece)).comments[0].id;
    const lock = await hold("update projects set archived_at = now() where id = $1", [x.project]);
    const reply = ownerComment(x.ws, x.piece, x.v1, "Respuesta", parent).catch((e) => e);
    await waitBlocked(1, "%from projects%");
    await lock.commit();
    expect(await reply).toMatchObject({ code: "project_archived" });
  });

  it("revocación confirmada entre el contexto y la escritura: la decisión en curso se rechaza", async () => {
    const x = await reviewFixture();
    const link = (await sql("select id from review_links where project_id = $1", [x.project]))[0].id;
    const lock = await hold("update review_links set revoked_at = now() where id = $1", [link]);
    const decide = reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid()).catch((e) => e);
    await waitBlocked(1, "%review_links%");
    await lock.commit();
    expect(await decide).toMatchObject({ code: "link_invalid" });
    expect(await decisions(x.piece)).toBe(0);
  });

  it("publicar una versión nueva vs decidir sobre la anterior: nunca queda una decisión sobre la v1 después de publicarse la v2", async () => {
    const x = await reviewFixture();
    await saveDraft(x.ws, x.piece, { body: "Texto v2", alt: "", image: "keep" });
    const lock = await hold("select id from pieces where id = $1 for update", [x.piece]);
    const decide = reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid()).catch((e) => e);
    await waitBlocked(1, "%from pieces%");
    const publish = publishDraft(x.ws.id, x.piece);
    await waitBlocked(2, "%from pieces%");
    await lock.commit();
    await publish;
    const r = await decide;
    // el orden real: la decisión entró primero (cola de bloqueos) → es historial válido de la v1; la publicación llegó después
    expect(r).toEqual({ outcome: "recorded" });
    const d = await getPieceDetail(x.ws.id, x.piece);
    expect(d.decisions.every((r2) => r2.version_id === x.v1)).toBe(true);
    expect(d.piece.status).toBe("in_review"); // la v2 vigente no tiene decisión
  });

  it("sin interbloqueos: archivar, reactivar, decidir y publicar concurrentes terminan sin errores de deadlock", async () => {
    const x = await reviewFixture();
    const outcomes: unknown[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await Promise.allSettled([
        reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid()),
        reviewerComment(x.ctx, x.piece, x.v1, `c${i}`, sid()),
        setArchived(x.ws.id, x.project, true),
        setArchived(x.ws.id, x.project, false),
        ownerComment(x.ws, x.piece, x.v1, `r${i}`),
      ]);
      outcomes.push(...r);
    }
    const deadlocks = outcomes.filter((o) => (o as PromiseRejectedResult).status === "rejected" && /deadlock|40P01/.test(String((o as PromiseRejectedResult).reason?.message ?? (o as PromiseRejectedResult).reason?.code)));
    expect(deadlocks).toHaveLength(0);
    const unexpected = outcomes.filter((o) => (o as PromiseRejectedResult).status === "rejected" && !["link_invalid", "project_archived"].includes((o as PromiseRejectedResult).reason?.code));
    expect(unexpected.map((o) => String((o as PromiseRejectedResult).reason?.code ?? (o as PromiseRejectedResult).reason))).toEqual([]);
  });
});
