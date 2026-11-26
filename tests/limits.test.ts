import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { PLAN, addDays } from "@/lib/limits";
import { setClock } from "@/server/clock";
import { closePool, db } from "@/server/db";
import { JOBS } from "@/server/jobs";
import { processDeletions, reserveObject } from "@/server/files";
import { createPiece, publishDraft, saveDraft } from "@/server/pieces";
import { createExampleProject, createProject, deleteProject, setArchived } from "@/server/projects";
import { storage } from "@/server/storage";
import { loadAccess, loadUsage } from "@/server/workspace";
import { file, makeOwner, png, resetClock, sql } from "./helpers";

afterAll(closePool);
afterEach(resetClock);
const code = (c: string) => ({ code: c });
const txt = (i: number) => ({ title: `Pieza ${i}`, body: `Texto ${i}`, alt: "" });

describe("límites de proyectos (servidor + base de datos)", () => {
  it("prueba: 1 proyecto activo; archivar libera cupo; reactivar respeta el límite", async () => {
    const { ws } = await makeOwner();
    const a = await createProject(ws, "Cliente A");
    await expect(createProject(ws, "Cliente B")).rejects.toMatchObject(code("limit_projects"));
    await setArchived(ws.id, a, true);
    const b = await createProject(ws, "Cliente B");
    await expect(setArchived(ws.id, a, false)).rejects.toMatchObject(code("limit_projects"));
    await setArchived(ws.id, b, true);
    await setArchived(ws.id, a, false);
  });

  it("solicitudes simultáneas no exceden el límite (5 a la vez con cupo 1)", async () => {
    const { ws } = await makeOwner();
    const r = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => createProject(ws, `P${i}`)));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(r.filter((x) => x.status === "rejected").every((x) => (x as PromiseRejectedResult).reason.code === "limit_projects")).toBe(true);
    expect((await sql("select count(*)::int n from projects where workspace_id = $1", [ws.id]))[0].n).toBe(1);
  });
});

describe("límites de piezas", () => {
  it("20 piezas en la prueba; no se restauran al borrar; simultáneas no pasan del límite", async () => {
    const { ws } = await makeOwner();
    const p = await createProject(ws, "Cliente");
    for (let i = 0; i < PLAN.trial.pieces - 5; i++) await createPiece(ws, p, txt(i));
    const r = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => createPiece(ws, p, txt(100 + i))));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(5);
    expect(r.filter((x) => x.status === "rejected").every((x) => (x as PromiseRejectedResult).reason.code === "limit_pieces")).toBe(true);
    const usage = await loadUsage(ws, await loadAccess(ws.id));
    expect(usage.piecesUsed).toBe(PLAN.trial.pieces);
    // borrar piezas NO devuelve cupo
    await sql("delete from pieces where workspace_id = $1", [ws.id]);
    await expect(createPiece(ws, p, txt(999))).rejects.toMatchObject(code("limit_pieces"));
  });
});

describe("proyecto de ejemplo y cuota (R8)", () => {
  it("las muestras consumen cuota; borrarlas no la devuelve; recrear o falsificar el ejemplo no regala altas", async () => {
    const { ws } = await makeOwner();
    const ordinary = await createProject(ws, "Cliente");
    for (let i = 0; i < PLAN.trial.pieces - 2; i++) await createPiece(ws, ordinary, txt(i)); // quedan 2 de 20
    const ex = await createExampleProject(ws); // las 2 muestras consumen las 2 últimas
    expect((await loadUsage(ws, await loadAccess(ws.id))).piecesUsed).toBe(PLAN.trial.pieces);
    await expect(createPiece(ws, ordinary, txt(98))).rejects.toMatchObject(code("limit_pieces"));
    // borrar las muestras no restaura el cupo; crear/borrar en el ejemplo tampoco
    await sql("delete from pieces where project_id = $1", [ex]);
    for (let i = 0; i < 25; i++) {
      await expect(createPiece(ws, ex, txt(100 + i))).rejects.toMatchObject(code("limit_pieces"));
    }
    // recrear el ejemplo (borrarlo y pedirlo otra vez) no es una fábrica de altas gratis
    await deleteProject(ws.id, ex, "Ejemplo: Café Brasa");
    await expect(createExampleProject(ws)).rejects.toMatchObject(code("limit_pieces"));
    expect((await sql("select count(*)::int n from projects where workspace_id = $1 and is_example", [ws.id]))[0].n).toBe(0); // todo-o-nada
    // falsificar el indicador por SQL directo no evade la cuota de piezas
    const fake = (await sql("insert into projects(workspace_id, name, is_example) values ($1,'Falso',true) returning id", [ws.id]))[0].id;
    await expect(db.q("insert into pieces(workspace_id, project_id, title) values ($1,$2,'x')", [ws.id, fake])).rejects.toMatchObject(code("limit_pieces"));
    // el indicador es inmutable después de crear el proyecto
    await expect(db.q("update projects set is_example = false where id = $1", [fake])).rejects.toMatchObject(code("example_flag_immutable"));
    await expect(db.q("update projects set is_example = true where id = $1", [ordinary])).rejects.toMatchObject(code("example_flag_immutable"));
  });

  it("con cuota disponible, una creación posterior en el ejemplo consume exactamente una unidad; dos concurrentes por el último lugar: una", async () => {
    const { ws } = await makeOwner();
    const ex = await createExampleProject(ws);
    const used = async () => (await loadUsage(ws, await loadAccess(ws.id))).piecesUsed;
    expect(await used()).toBe(2);
    await createPiece(ws, ex, txt(1));
    expect(await used()).toBe(3);
    await sql("update access_periods set pieces_used = $2 where workspace_id = $1 and kind = 'trial'", [ws.id, PLAN.trial.pieces - 1]);
    const r = await Promise.allSettled([createPiece(ws, ex, txt(2)), createPiece(ws, ex, txt(3)), createPiece(ws, ex, txt(4))]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await used()).toBe(PLAN.trial.pieces);
  });
});

describe("límite de versiones", () => {
  it("20 versiones por pieza; la 21 se rechaza", async () => {
    const { ws } = await makeOwner();
    const p = await createProject(ws, "Cliente");
    const piece = await createPiece(ws, p, txt(1));
    await publishDraft(ws.id, piece);
    for (let v = 2; v <= PLAN.paid.versions; v++) {
      await saveDraft(ws, piece, { body: `Texto v${v}`, alt: "", image: "keep" });
      expect(await publishDraft(ws.id, piece)).toBe(v);
    }
    await expect(saveDraft(ws, piece, { body: "Una más", alt: "", image: "keep" })).rejects.toMatchObject(code("limit_versions"));
  });
});

describe("almacenamiento y archivos", () => {
  const img = png(64, 64);

  it("bytes acumulados: simultáneas no superan el límite, sin dobles incrementos ni reservas huérfanas", async () => {
    const { ws } = await makeOwner();
    const p = await createProject(ws, "Cliente");
    const buf = await img;
    // Deja espacio exacto para 2 imágenes (+10 bytes): relleno insertado por el mismo trigger de cuota.
    const fill = PLAN.trial.bytes - (2 * buf.length + 10);
    await sql("insert into storage_objects(workspace_id, storage_key, bytes, mime, status) values ($1, $2, $3, 'image/png', 'ready')", [ws.id, `${ws.id}/00000000-0000-0000-0000-000000000001`, fill]);
    const r = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => createPiece(ws, p, { ...txt(i), file: file(buf, "a.png", "image/png") })));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(2);
    expect(r.filter((x) => x.status === "rejected").map((x) => (x as PromiseRejectedResult).reason.code).every((c) => c === "limit_storage" || c === "limit_pieces")).toBe(true);
    const w = (await sql("select storage_bytes from workspaces where id = $1", [ws.id]))[0];
    expect(Number(w.storage_bytes)).toBe(fill + 2 * buf.length);
    const left = await sql("select status, count(*)::int n from storage_objects where workspace_id = $1 group by status", [ws.id]);
    expect(left.find((x) => x.status === "reserved")).toBeUndefined();
    // los archivos de reservas canceladas no quedaron en disco
    const onDisk = fs.readdirSync(path.join(process.env.STORAGE_DIR!, ws.id));
    expect(onDisk).toHaveLength(2);
  });

  it("archivar NO libera almacenamiento; solo borrar archivos lo libera, y el borrado fallido se reintenta", async () => {
    const { ws } = await makeOwner();
    const p = await createProject(ws, "Cliente");
    const buf = await img;
    await createPiece(ws, p, { ...txt(1), file: file(buf, "a.png", "image/png") });
    const bytes = () => sql("select storage_bytes from workspaces where id = $1", [ws.id]).then((r) => Number(r[0].storage_bytes));
    expect(await bytes()).toBe(buf.length);
    await setArchived(ws.id, p, true);
    expect(await bytes()).toBe(buf.length);

    const spy = vi.spyOn(storage(), "del").mockRejectedValueOnce(new Error("almacenamiento caído"));
    await deleteProject(ws.id, p, "Cliente");
    expect(await bytes()).toBe(buf.length); // el borrado de archivo falló: los bytes siguen contados
    expect((await sql("select state, attempts from storage_deletions where workspace_id = $1", [ws.id]))[0]).toMatchObject({ state: "pending", attempts: 1 });
    spy.mockRestore();
    setClock(new Date(Date.now() + 10 * 60_000)); // vence la espera de reintento
    expect(await processDeletions({ wsId: ws.id })).toMatchObject({ done: 1, failed: 0 });
    expect(await bytes()).toBe(0); // nunca negativo
    expect(fs.existsSync(path.join(process.env.STORAGE_DIR!, ws.id)) ? fs.readdirSync(path.join(process.env.STORAGE_DIR!, ws.id)) : []).toHaveLength(0);
  });

  it("cargas abandonadas se limpian con el job y devuelven sus bytes", async () => {
    const { ws } = await makeOwner();
    const buf = await img;
    const o = await reserveObject(ws.id, { mime: "image/png", width: 64, height: 64 }, buf);
    expect(Number((await sql("select storage_bytes from workspaces where id = $1", [ws.id]))[0].storage_bytes)).toBe(buf.length);
    // dentro de 10 min NO se toca; a los 31 min sí
    setClock(addDays(new Date(), 0));
    expect((await JOBS.uploads()) as { abandoned: number }).toMatchObject({ abandoned: 0 });
    setClock(new Date(Date.now() + 31 * 60_000));
    expect((await JOBS.uploads()) as { abandoned: number }).toMatchObject({ abandoned: 1 });
    expect(Number((await sql("select storage_bytes from workspaces where id = $1", [ws.id]))[0].storage_bytes)).toBe(0);
    expect(await storage().get(o.key)).toBeNull();
  });
});
