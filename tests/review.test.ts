import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { addDays } from "@/lib/limits";
import { setClock } from "@/server/clock";
import { closePool, db, snapshot } from "@/server/db";
import { createPiece, discardDraft, getPieceDetail, listPieces, ownerComment, publishDraft, resolveComment, saveDraft } from "@/server/pieces";
import { createProject, setArchived } from "@/server/projects";
import { createReviewLink, listLinks, reviewerObject, openLink, renewLink, reviewerComment, reviewerContext, reviewerDecide, reviewerPiece, reviewerPieces, revokeLink, setReviewerName, type RCtx } from "@/server/review";
import { reviewFixture } from "./fixtures";
import { file, makeOwner, png, resetClock, sid, sql } from "./helpers";

afterAll(closePool);
afterEach(resetClock);

type Fx = Awaited<ReturnType<typeof fixture>>;
async function session(token: string, name?: string): Promise<RCtx> {
  const s = (await openLink(token))!;
  let ctx = (await reviewerContext(s.secret))!;
  if (name) { await setReviewerName(ctx, name); ctx = (await reviewerContext(s.secret))!; }
  return ctx;
}
async function fixture() {
  const o = await makeOwner("owner");
  const project = await createProject(o.ws, "Cliente Uno");
  // Con plan pagado simulado: más de 1 proyecto para tener un segundo proyecto no compartido.
  await sql("insert into orders(id, workspace_id, owner_user_id, amount_cents, currency, access_days, environment, status) values (gen_random_uuid(), $1, $2, 24900, 'MXN', 30, 'test', 'approved')", [o.ws.id, o.userId]);
  const order = (await sql("select id from orders where workspace_id = $1", [o.ws.id]))[0].id;
  await sql("insert into access_periods(workspace_id, kind, starts_at, ends_at, order_id, paid_at, funded_by_payment) values ($1,'paid', now(), now() + interval '30 days', $2, now(), 'fixture-pago')", [o.ws.id, order]);
  const other = await createProject(o.ws, "Otro cliente");
  const published = await createPiece(o.ws, project, { title: "Publicada", body: "Texto público", alt: "alt", notes: "NOTA-INTERNA-SECRETA", file: file(await png(), "a.png", "image/png") });
  await publishDraft(o.ws.id, published);
  const draftOnly = await createPiece(o.ws, project, { title: "Solo borrador", body: "BORRADOR-SECRETO", alt: "", file: file(await png(40, 40), "d.png", "image/png") });
  const inOther = await createPiece(o.ws, other, { title: "En otro proyecto", body: "OTRO-PROYECTO-SECRETO", alt: "" });
  await publishDraft(o.ws.id, inOther);
  const link = await createReviewLink(o.ws, project);
  return { ...o, project, other, published, draftOnly, inOther, link };
}
const cur = async (fx: Fx, pieceId: string) => (await getPieceDetail(fx.ws.id, pieceId)).piece.published_version_id!;

describe("revisor externo: alcance", () => {
  let fx: Fx;
  beforeAll(async () => { fx = await fixture(); });

  it("solo ve piezas publicadas del proyecto compartido, sin notas internas, borradores ni otros proyectos", async () => {
    const ctx = await session(fx.link.token);
    const list = await reviewerPieces(ctx);
    expect(list.map((p) => p.id)).toEqual([fx.published]);
    await expect(reviewerPiece(ctx, fx.draftOnly)).rejects.toMatchObject({ code: "not_found" });
    await expect(reviewerPiece(ctx, fx.inOther)).rejects.toMatchObject({ code: "not_found" });
    const everything = JSON.stringify([list, await reviewerPiece(ctx, fx.published), ctx]);
    for (const secret of ["NOTA-INTERNA-SECRETA", "BORRADOR-SECRETO", "OTRO-PROYECTO-SECRETO", "internal_notes", "storage_key", "amount_cents"]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("acceso a imágenes: solo las de versiones publicadas del proyecto compartido", async () => {
    const ctx = await session(fx.link.token);
    const pub = (await reviewerPiece(ctx, fx.published)).versions[0];
    expect(await reviewerObject(ctx, pub.image_object_id!)).toBeTruthy();
    const draftImg = (await getPieceDetail(fx.ws.id, fx.draftOnly)).versions[0].image_object_id!;
    expect(await reviewerObject(ctx, draftImg)).toBeUndefined();
    // otra cuenta: un id de objeto ajeno tampoco
    const B = await makeOwner("b");
    const pb = await createProject(B.ws, "B");
    const piece = await createPiece(B.ws, pb, { title: "B", body: "", alt: "", file: file(await png(33, 33), "b.png", "image/png") });
    await publishDraft(B.ws.id, piece);
    const bImg = (await getPieceDetail(B.ws.id, piece)).versions[0].image_object_id!;
    expect(await reviewerObject(ctx, bImg)).toBeUndefined();
  });

  it("un secreto inventado o alterado no abre nada", async () => {
    expect(await openLink("x".repeat(43))).toBeNull();
    const t = fx.link.token;
    expect(await openLink(t.slice(0, -1) + (t.endsWith("A") ? "Q" : "A"))).toBeNull(); // un solo carácter distinto
    expect(await openLink(t + "x")).toBeNull();
    expect(await reviewerContext("no-existe")).toBeNull();
    expect(await reviewerContext(undefined)).toBeNull();
  });
});

describe("enlace de revisión: vigencia", () => {
  it("válido → expirado → renovado", async () => {
    const fx = await fixture();
    const open = await openLink(fx.link.token);
    expect(await reviewerContext(open!.secret)).toBeTruthy();
    setClock(addDays(new Date(), 31)); // expira a los 30 días
    expect(await openLink(fx.link.token)).toBeNull();
    expect(await reviewerContext(open!.secret)).toBeNull(); // la sesión ya abierta tampoco sirve
    resetClock();
    const [l] = await listLinks(fx.ws.id, fx.project);
    await sql("update review_links set expires_at = now() - interval '1 day' where id = $1", [l.id]);
    expect((await listLinks(fx.ws.id, fx.project))[0].state).toBe("expired");
    expect(await openLink(fx.link.token)).toBeNull();
    await renewLink(fx.ws.id, l.id);
    expect((await listLinks(fx.ws.id, fx.project))[0].state).toBe("active");
    expect(await reviewerContext((await openLink(fx.link.token))!.secret)).toBeTruthy();
  });

  it("revocar corta de inmediato incluso una sesión ya abierta, y renovar no lo revive", async () => {
    const fx = await fixture();
    const s = (await openLink(fx.link.token))!;
    expect(await reviewerContext(s.secret)).toBeTruthy();
    const [l] = await listLinks(fx.ws.id, fx.project);
    await revokeLink(fx.ws.id, l.id);
    expect(await reviewerContext(s.secret)).toBeNull();
    expect(await openLink(fx.link.token)).toBeNull();
    await expect(renewLink(fx.ws.id, l.id)).rejects.toMatchObject({ code: "link_not_renewable" });
    expect(await reviewerContext(s.secret)).toBeNull();
  });

  it("una petición que obtuvo su contexto ANTES de revocar no puede comentar ni decidir DESPUÉS", async () => {
    const fx = await fixture();
    const ctx = await session(fx.link.token, "Ana");
    const v1 = await cur(fx, fx.published);
    const [l] = await listLinks(fx.ws.id, fx.project);
    await revokeLink(fx.ws.id, l.id); // llega la revocación con el contexto ya en memoria
    await expect(reviewerComment(ctx, fx.published, v1, "tarde", sid())).rejects.toMatchObject({ code: "link_invalid" });
    await expect(reviewerDecide(ctx, fx.published, v1, "approved", undefined, sid())).rejects.toMatchObject({ code: "link_invalid" });
    expect((await sql("select count(*)::int n from decisions where piece_id = $1", [fx.published]))[0].n).toBe(0);
    expect((await sql("select count(*)::int n from comments where piece_id = $1 and author_kind = 'reviewer'", [fx.published]))[0].n).toBe(0);
  });

  it("las lecturas de una pieza no lanzan consultas simultáneas sobre un mismo cliente (pg@9 lo prohibirá)", async () => {
    const warnings: string[] = [];
    const h = (w: Error) => warnings.push(String(w.message));
    process.on("warning", h);
    try {
      const fx = await fixture();
      const ctx = await session(fx.link.token, "Ana");
      await getPieceDetail(fx.ws.id, fx.published);
      await reviewerPiece(ctx, fx.published);
      await new Promise((r) => setTimeout(r, 50));
    } finally { process.off("warning", h); }
    expect(warnings.filter((m) => /already executing a query/i.test(m))).toEqual([]);
  });

  it("la lectura de una pieza es una instantánea: publicar a mitad de la lectura no mezcla estados", async () => {
    const fx = await fixture();
    await saveDraft(fx.ws, fx.published, { body: "Texto v2", alt: "", image: "keep" });
    const seen = await snapshot(async (q) => {
      const a = await q.one<{ n: number }>("select count(*)::int n from piece_versions where piece_id = $1 and state = 'published'", [fx.published]);
      await publishDraft(fx.ws.id, fx.published); // otra conexión publica mientras se lee
      const b = await q.one<{ n: number }>("select count(*)::int n from piece_versions where piece_id = $1 and state = 'published'", [fx.published]);
      return [a!.n, b!.n];
    });
    expect(seen).toEqual([1, 1]);
    expect((await sql("select count(*)::int n from piece_versions where piece_id = $1 and state = 'published'", [fx.published]))[0].n).toBe(2);
  });

  it("archivar el proyecto también corta el acceso externo", async () => {
    const fx = await fixture();
    const s = (await openLink(fx.link.token))!;
    expect(await reviewerContext(s.secret)).toBeTruthy();
    await setArchived(fx.ws.id, fx.project, true);
    expect(await reviewerContext(s.secret)).toBeNull();
    expect(await openLink(fx.link.token)).toBeNull();
  });

  it("con la vigencia del propietario terminada se puede leer pero no comentar ni decidir", async () => {
    const o = await makeOwner("trial");
    const project = await createProject(o.ws, "Cliente");
    const piece = await createPiece(o.ws, project, { title: "P", body: "Texto", alt: "" });
    await publishDraft(o.ws.id, piece);
    const link = await createReviewLink(o.ws, project);
    const s = (await openLink(link.token))!;
    let ctx = (await reviewerContext(s.secret))!;
    await setReviewerName(ctx, "Ana");
    const v = (await getPieceDetail(o.ws.id, piece)).piece.published_version_id!;
    ctx = (await reviewerContext(s.secret))!;
    expect(ctx.canWrite).toBe(true);
    await reviewerComment(ctx, piece, v, "Mientras había acceso", sid()); // funciona
    setClock(addDays(new Date(), 10)); // la prueba (7 d) venció; el enlace (30 d) sigue vigente
    const late = (await reviewerContext(s.secret))!;
    expect(late).toBeTruthy();
    expect(late.canWrite).toBe(false);
    expect(await reviewerPieces(late)).toHaveLength(1);
    await expect(reviewerComment(late, piece, v, "tarde", sid())).rejects.toMatchObject({ code: "access_expired" });
    await expect(reviewerDecide(late, piece, v, "approved", undefined, sid())).rejects.toMatchObject({ code: "access_expired" });
    // aunque la comprobación de aplicación se saltara, la base de datos también lo impide
    await expect(db.q("insert into decisions(workspace_id, piece_id, version_id, decision, reviewer_name) values ($1,$2,$3,'approved','x')", [o.ws.id, piece, v])).rejects.toMatchObject({ code: "access_expired" });
  });
});

describe("comentarios y decisiones", () => {
  it("nombre obligatorio; comentario y cambios solicitados quedan en la versión exacta", async () => {
    const fx = await fixture();
    const anon = await session(fx.link.token); // sin nombre
    const v1 = await cur(fx, fx.published);
    await expect(reviewerComment(anon, fx.published, v1, "hola", sid())).rejects.toMatchObject({ code: "name_required" });
    const ctx = await session(fx.link.token, "Marta (cliente)");
    await reviewerComment(ctx, fx.published, v1, "El logo se ve chico", sid());
    await expect(reviewerDecide(ctx, fx.published, v1, "changes_requested", "   ", sid())).rejects.toMatchObject({ code: "comment_required" });
    await reviewerDecide(ctx, fx.published, v1, "changes_requested", "Subir logo 20%", sid());
    const det = await getPieceDetail(fx.ws.id, fx.published);
    expect(det.piece.status).toBe("changes_requested");
    expect(det.comments.every((c) => c.version_id === v1)).toBe(true);
    expect(det.decisions).toMatchObject([{ version_id: v1, decision: "changes_requested", reviewer_name: "Marta (cliente)" }]);
    // el propietario responde y resuelve: resolver NO aprueba
    const first = det.comments.find((c) => c.author_kind === "reviewer")!;
    await ownerComment(fx.ws, fx.published, v1, "Listo, versión 2 en camino", first.id);
    await resolveComment(fx.ws.id, first.id, true);
    expect((await getPieceDetail(fx.ws.id, fx.published)).piece.status).toBe("changes_requested");
  });

  it("publicar una versión nueva deja la pieza pendiente sin borrar decisiones; una decisión obsoleta se rechaza", async () => {
    const fx = await fixture();
    const ctx = await session(fx.link.token, "Marta");
    const v1 = await cur(fx, fx.published);
    await reviewerDecide(ctx, fx.published, v1, "approved", undefined, sid());
    expect((await getPieceDetail(fx.ws.id, fx.published)).piece.status).toBe("approved");
    await saveDraft(fx.ws, fx.published, { body: "Texto corregido", alt: "alt", image: "keep" });
    // el borrador no es visible ni cambia el estado
    expect((await reviewerPiece(ctx, fx.published)).versions).toHaveLength(1);
    expect((await getPieceDetail(fx.ws.id, fx.published)).piece.status).toBe("approved");
    await publishDraft(fx.ws.id, fx.published);
    const det = await getPieceDetail(fx.ws.id, fx.published);
    expect(det.piece.status).toBe("in_review");
    expect(det.decisions).toHaveLength(1); // la aprobación de v1 sigue en el historial
    expect(det.decisions[0].version_id).toBe(v1);
    // la revisora tenía abierta la versión 1: su decisión/comentario se rechazan
    await expect(reviewerDecide(ctx, fx.published, v1, "approved", undefined, sid())).rejects.toMatchObject({ code: "stale_version" });
    await expect(reviewerComment(ctx, fx.published, v1, "tarde", sid())).rejects.toMatchObject({ code: "stale_version" });
    // las versiones antiguas se pueden ver (publicadas), pero no aprueban la actual
    expect((await reviewerPiece(ctx, fx.published)).versions.map((v) => v.version_no)).toEqual([2, 1]);
    const v2 = await cur(fx, fx.published);
    await reviewerDecide(ctx, fx.published, v2, "approved", undefined, sid());
    const after = await getPieceDetail(fx.ws.id, fx.published);
    expect(after.decisions.map((d) => d.version_id)).toEqual([v1, v2]);
    expect(after.piece.status).toBe("approved");
  });

  it("una versión publicada es inmutable también para SQL directo con el rol de la aplicación", async () => {
    const fx = await fixture();
    const v1 = await cur(fx, fx.published);
    await expect(db.q("update piece_versions set body = 'alterado' where id = $1", [v1])).rejects.toMatchObject({ code: "version_immutable" });
    await expect(db.q("update piece_versions set image_object_id = null where id = $1", [v1])).rejects.toMatchObject({ code: "version_immutable" });
    expect((await getPieceDetail(fx.ws.id, fx.published)).versions[0].body).toBe("Texto público");
  });

  it("decisiones: el reintento de UN envío es idempotente; dos acciones distintas conservan su historial; dos revisores quedan registrados", async () => {
    const fx = await fixture();
    const a = await session(fx.link.token, "Ana");
    const b = await session(fx.link.token, "Beto");
    const v1 = await cur(fx, fx.published);
    // doble clic / reintento concurrente del MISMO envío (mismo id, mismo contenido): un solo registro
    const same = sid();
    const rr = await Promise.all([1, 2, 3].map(() => reviewerDecide(a, fx.published, v1, "approved", undefined, same)));
    expect(rr.filter((r) => r.outcome === "recorded")).toHaveLength(1);
    expect(rr.filter((r) => r.outcome === "replayed")).toHaveLength(2);
    // otra persona decide distinto: ambas quedan, la vigente es la última, ninguna sobrescribe
    await reviewerDecide(b, fx.published, v1, "changes_requested", "No me gusta el color", sid());
    const det = await getPieceDetail(fx.ws.id, fx.published);
    expect(det.decisions.map((d) => [d.reviewer_name, d.decision])).toEqual([["Ana", "approved"], ["Beto", "changes_requested"]]);
    expect(det.piece.status).toBe("changes_requested");
    expect(det.piece.decision_by).toBe("Beto");
    // el historial es inmutable aun con SQL directo del rol de la aplicación
    await expect(db.q("update decisions set decision = 'approved'")).rejects.toThrow(/permission denied/);
  });

  it("publicar y decidir al mismo tiempo: la decisión queda en la versión que se vio o se rechaza como obsoleta", async () => {
    for (let i = 0; i < 5; i++) {
      const fx = await fixture();
      const ctx = await session(fx.link.token, "Ana");
      const v1 = await cur(fx, fx.published);
      await saveDraft(fx.ws, fx.published, { body: `Texto nuevo ${i}`, alt: "", image: "keep" });
      const [pub, dec] = await Promise.allSettled([publishDraft(fx.ws.id, fx.published), reviewerDecide(ctx, fx.published, v1, "approved", undefined, sid())]);
      expect(pub.status).toBe("fulfilled");
      if (dec.status === "rejected") expect((dec.reason as { code: string }).code).toBe("stale_version");
      const det = await getPieceDetail(fx.ws.id, fx.published);
      for (const d of det.decisions) expect(d.version_id).toBe(v1); // nunca sobre la v2
      expect(det.piece.status).toBe("in_review"); // la v2 vigente no tiene decisión
      expect((await listPieces(fx.ws.id, fx.project))[0] ?? null).toBeTruthy();
    }
  });
});

describe("F02 · el título es parte de la versión: un borrador no filtra su título", () => {
  async function approvedV1() {
    const x = await reviewFixture();
    await reviewerDecide(x.ctx, x.piece, x.v1, "approved", undefined, sid());
    return x;
  }
  const seen = async (x: Awaited<ReturnType<typeof reviewFixture>>) => ({
    list: (await reviewerPieces(x.ctx)).map((p) => p.title),
    detail: (await reviewerPiece(x.ctx, x.piece)).piece,
  });

  it("escenario original: aprobar v1, editar título y texto para v2 y guardar SIN publicar → el revisor sigue viendo el título aprobado", async () => {
    const x = await approvedV1();
    await saveDraft(x.ws, x.piece, { title: "TITULO PRIVADO NO PUBLICADO", body: "Texto v2", alt: "", image: "keep" });
    const s = await seen(x);
    expect(s.list).toEqual(["Pieza"]);
    expect(s.detail).toMatchObject({ title: "Pieza", status: "approved", published_no: 1 });
    expect(JSON.stringify(s)).not.toContain("TITULO PRIVADO"); // ni en la lista ni en el detalle
    expect((await getPieceDetail(x.ws.id, x.piece)).piece.title).toBe("TITULO PRIVADO NO PUBLICADO"); // el propietario sí ve su título de trabajo
    await publishDraft(x.ws.id, x.piece);
    const after = await seen(x);
    expect(after.list).toEqual(["TITULO PRIVADO NO PUBLICADO"]);
    expect(after.detail).toMatchObject({ title: "TITULO PRIVADO NO PUBLICADO", status: "in_review", published_no: 2 });
  });

  it("cambiar SOLO el título de una versión publicada crea un borrador nuevo (no modifica lo aprobado); descartarlo restaura el título de trabajo", async () => {
    const x = await approvedV1();
    const r = await saveDraft(x.ws, x.piece, { title: "Solo cambia el título", body: "Texto", alt: "", image: "keep" });
    expect(r).toMatchObject({ versionNo: 2, createdNew: true });
    expect((await seen(x)).detail).toMatchObject({ title: "Pieza", status: "approved" });
    await discardDraft(x.ws.id, x.piece);
    expect((await getPieceDetail(x.ws.id, x.piece)).piece.title).toBe("Pieza");
    expect((await sql("select count(*)::int n from piece_versions where piece_id = $1", [x.piece]))[0].n).toBe(1);
    // guardar sin cambios reales no crea versión
    expect(await saveDraft(x.ws, x.piece, { title: "Pieza", body: "Texto", alt: "", image: "keep" })).toMatchObject({ versionNo: 1, createdNew: false });
  });

  it("editar el título de un borrador existente lo guarda en ESE borrador; cada versión publicada conserva su título", async () => {
    const x = await approvedV1();
    await saveDraft(x.ws, x.piece, { title: "Título v2", body: "Texto v2", alt: "", image: "keep" });
    await saveDraft(x.ws, x.piece, { title: "Título v2 corregido", body: "Texto v2", alt: "", image: "keep" }); // sigue siendo el mismo borrador
    await publishDraft(x.ws.id, x.piece);
    await saveDraft(x.ws, x.piece, { title: "Título v3 (borrador)", body: "Texto v3", alt: "", image: "keep" });
    const titles = (await sql("select version_no, state, title from piece_versions where piece_id = $1 order by version_no", [x.piece])).map((r) => `${r.version_no}:${r.state}:${r.title}`);
    expect(titles).toEqual(["1:published:Pieza", "2:published:Título v2 corregido", "3:draft:Título v3 (borrador)"]);
    expect((await seen(x)).detail.title).toBe("Título v2 corregido");
  });
});
