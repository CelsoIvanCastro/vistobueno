import { afterAll, afterEach, describe, expect, it } from "vitest";
import { TITLE_UNAVAILABLE, publicVersionTitle } from "@/lib/titles";
import { closePool } from "@/server/db";
import { getPieceDetail, publishDraft, saveDraft } from "@/server/pieces";
import { createProject } from "@/server/projects";
import { createReviewLink, reviewerDecide, reviewerPiece, reviewerPieces } from "@/server/review";
import { migrate } from "../scripts/migrate";
import { reviewFixture, reviewerSession } from "./fixtures";
import { makeOwner, newDatabase, q, sid, sql, useEnv } from "./helpers";

afterAll(closePool);
let restore: (() => Promise<void>) | undefined;
afterEach(async () => { await restore?.(); restore = undefined; });

const PRIVATE_TITLE = "PRIVADO_V3_TRAS_PUBLICACION_LEGADA";
const PRIVATE_BODY = "Cuerpo privado v3";

describe("G01 · versiones heredadas (anteriores a 0011): nunca se sustituye un título desconocido por el título mutable de la pieza", () => {
  it("transición REAL desde 0010: v1 publicada + v2 borrador → 0011/0012 → publicar v2 intacta → aprobar → v3 privada: el cliente jamás ve el título ni el cuerpo de v3", async () => {
    const d = await newDatabase("vb_g01", { upTo: "0010", declare: "development" });
    restore = await useEnv({ DATABASE_URL: d.app });
    // datos ficticios heredados creados con la aplicación (sin tocar columnas de título, que aún no existen) y SQL
    const o = await makeOwner("legado");
    const project = await createProject(o.ws, "Proyecto ficticio");
    const piece = (await q(d.admin, "insert into pieces(workspace_id, project_id, title) values ($1,$2,'Titulo de trabajo legado') returning id", [o.ws.id, project]))[0].id as string;
    await q(d.admin, "insert into piece_versions(workspace_id, piece_id, version_no, body, state, published_at) values ($1,$2,1,'Texto v1','published', now()), ($1,$2,2,'Texto v2','draft', null)", [o.ws.id, piece]);
    // una pieza heredada SIN borrador: su título publicado sí existe y debe conservarse
    const solo = (await q(d.admin, "insert into pieces(workspace_id, project_id, title) values ($1,$2,'Titulo vigente conservado') returning id", [o.ws.id, project]))[0].id as string;
    await q(d.admin, "insert into piece_versions(workspace_id, piece_id, version_no, body, state, published_at) values ($1,$2,1,'Texto solo','published', now())", [o.ws.id, solo]);
    // una pieza heredada con VARIAS versiones publicadas y sin borrador (título de trabajo = el de la última): 0011 lo copiaba a todas
    const multi = (await q(d.admin, "insert into pieces(workspace_id, project_id, title) values ($1,$2,'Titulo B (actual)') returning id", [o.ws.id, project]))[0].id as string;
    await q(d.admin, "insert into piece_versions(workspace_id, piece_id, version_no, body, state, published_at) values ($1,$2,1,'Texto A','published', now() - interval '2 days'), ($1,$2,2,'Texto B','published', now() - interval '1 day')", [o.ws.id, multi]);
    const link = await createReviewLink(o.ws, project);
    const ctx = await reviewerSession(link.token, "Revisor ficticio");

    // Instalación que YA aplicó 0011–0014: queda el relleno de 0011 (título actual en TODAS las versiones de la pieza sin borrador)...
    expect(await migrate(d.admin, { dev: true, upTo: "0014" })).toEqual(expect.arrayContaining([expect.stringContaining("0011"), expect.stringContaining("0012")]));
    expect((await q(d.admin, "select title from piece_versions where piece_id = $1 and version_no = 1", [multi]))[0].title).toBe("Titulo B (actual)"); // el estado erróneo
    // ...y 0015 lo corrige sin tocar lo demás.
    expect(await migrate(d.admin, { dev: true })).toEqual([expect.stringContaining("0015"), expect.stringContaining("0016")]);
    const migrated = await q(d.admin, "select p.title ptitle, v.version_no, v.state, v.title from piece_versions v join pieces p on p.id = v.piece_id order by p.title, v.version_no");
    expect(migrated.map((r) => [r.ptitle, r.version_no, r.state, r.title])).toEqual([
      ["Titulo B (actual)", 1, "published", null], // versión ANTERIOR a la vigente: su título real se desconoce (0011 le copiaba el actual; 0015 lo revierte)
      ["Titulo B (actual)", 2, "published", "Titulo B (actual)"], // la vigente: el título que describía
      ["Titulo de trabajo legado", 1, "published", null], // irrecuperable: NULL, sin inventar
      ["Titulo de trabajo legado", 2, "draft", null],
      ["Titulo vigente conservado", 1, "published", "Titulo vigente conservado"], // única versión publicada: conservado
    ]);
    // el revisor ve «Versión 1» de la pieza de varias versiones con la indicación neutra, no con el título de la versión 2
    const multiSeen = await reviewerPiece(ctx, multi);
    expect(multiSeen.versions.map((v) => [v.version_no, publicVersionTitle(v)])).toEqual([[2, "Titulo B (actual)"], [1, TITLE_UNAVAILABLE]]);

    // el cliente ve la pieza heredada con borrador abierto: título neutro (NO el de trabajo de la pieza)
    expect((await reviewerPiece(ctx, piece)).piece.title).toBe(TITLE_UNAVAILABLE);
    expect((await reviewerPieces(ctx)).map((p) => p.title).sort()).toEqual(["Titulo B (actual)", "Titulo vigente conservado", TITLE_UNAVAILABLE].sort());

    // publicar el borrador heredado INTACTO captura su título antes de volverlo inmutable
    await publishDraft(o.ws.id, piece);
    const v2 = (await q(d.admin, "select id, title, state from piece_versions where piece_id = $1 and version_no = 2", [piece]))[0];
    expect(v2).toMatchObject({ state: "published", title: "Titulo de trabajo legado" });
    await expect(q(d.admin, "update piece_versions set title = 'otro' where id = $1", [v2.id])).rejects.toThrow(/version_immutable/); // y ya es inmutable

    // aprobar v2 y guardar v3 con título y cuerpo privados
    await reviewerDecide(ctx, piece, v2.id, "approved", undefined, sid());
    await saveDraft(o.ws, piece, { title: PRIVATE_TITLE, body: PRIVATE_BODY, alt: "", image: "keep" });

    const seen = await reviewerPiece(ctx, piece);
    const everything = JSON.stringify([seen, await reviewerPieces(ctx)]);
    expect(everything).not.toContain(PRIVATE_TITLE); // antes: el cliente veía el título de v3 junto a la versión 2 aprobada
    expect(everything).not.toContain(PRIVATE_BODY);
    expect(seen.piece).toMatchObject({ title: "Titulo de trabajo legado", status: "approved", published_no: 2 }); // el título de v2, el capturado
    expect(seen.versions.map((v) => [v.version_no, publicVersionTitle(v)])).toEqual([[2, "Titulo de trabajo legado"], [1, TITLE_UNAVAILABLE]]);
    // el propietario sigue viendo su título de trabajo y el borrador v3
    expect((await getPieceDetail(o.ws.id, piece)).piece.title).toBe(PRIVATE_TITLE);
  });

  it("la base impide publicar una versión sin título (restricción NOT VALID: no afecta a lo histórico) y la instalación limpia la incluye", async () => {
    const x = await reviewFixture();
    const con = (await sql("select convalidated from pg_constraint where conname = 'piece_versions_published_has_title'"))[0];
    expect(con).toBeDefined();
    expect(con.convalidated).toBe(false); // NOT VALID a propósito
    // un borrador sin título (como el heredado) no se puede publicar por SQL directo...
    await sql("insert into piece_versions(workspace_id, piece_id, version_no, body, state) values ($1,$2,2,'sin titulo','draft')", [x.ws.id, x.piece]);
    await expect(sql("update piece_versions set state = 'published', published_at = now() where piece_id = $1 and version_no = 2", [x.piece])).rejects.toThrow(/piece_versions_published_has_title/);
    // ...ni insertar una publicada sin título
    await expect(sql("insert into piece_versions(workspace_id, piece_id, version_no, body, state, published_at) values ($1,$2,3,'x','published', now())", [x.ws.id, x.piece])).rejects.toThrow(/piece_versions_published_has_title/);
    // pero la aplicación sí lo publica (captura el título de trabajo)
    await publishDraft(x.ws.id, x.piece);
    expect((await sql("select title from piece_versions where piece_id = $1 and version_no = 2", [x.piece]))[0].title).toBe("Pieza");
  });
});

describe("G02 · el historial muestra el título de la versión seleccionada, no el vigente", () => {
  it("v1 aprobada «Oferta original v1» + v2 «Oferta nueva v2 SIN APROBAR» pendiente: cada versión trae su título, cuerpo y decisión; v2 sigue sin aprobar en la base", async () => {
    const x = await reviewFixture("Ana", { title: "Oferta original v1", body: "Cuerpo original v1" });
    await reviewerDecide(x.ctx, x.piece, x.v1, "approved", "Comentario de v1", sid());
    await saveDraft(x.ws, x.piece, { title: "Oferta nueva v2 SIN APROBAR", body: "Cuerpo nuevo v2", alt: "Alt v2", image: "keep" });
    await publishDraft(x.ws.id, x.piece);

    const seen = await reviewerPiece(x.ctx, x.piece);
    const [v2, v1] = seen.versions;
    expect([v1.version_no, publicVersionTitle(v1), v1.body]).toEqual([1, "Oferta original v1", "Cuerpo original v1"]);
    expect([v2.version_no, publicVersionTitle(v2), v2.body, v2.alt_text]).toEqual([2, "Oferta nueva v2 SIN APROBAR", "Cuerpo nuevo v2", "Alt v2"]);
    // decisión y comentario pertenecen a v1; v2 no tiene ninguna
    expect(seen.decisions.filter((d) => d.version_id === v1.id).map((d) => d.decision)).toEqual(["approved"]);
    expect(seen.comments.filter((c) => c.version_id === v1.id).map((c) => c.body)).toEqual(["Comentario de v1"]);
    expect(seen.decisions.filter((d) => d.version_id === v2.id)).toHaveLength(0);
    expect(seen.comments.filter((c) => c.version_id === v2.id)).toHaveLength(0);
    // el título vigente (piece.title) es el de v2 y su estado es "en revisión": v2 NO se aprobó
    expect(seen.piece).toMatchObject({ title: "Oferta nueva v2 SIN APROBAR", status: "in_review", published_no: 2 });
    expect((await sql("select count(*)::int n from decisions where version_id = $1", [v2.id]))[0].n).toBe(0);
    // el propietario recibe el título de cada versión (vista histórica)
    const owner = await getPieceDetail(x.ws.id, x.piece);
    expect(owner.versions.map((v) => [v.version_no, v.title])).toEqual([[2, "Oferta nueva v2 SIN APROBAR"], [1, "Oferta original v1"]]);
  });
});
