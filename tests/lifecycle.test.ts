import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { PLAN, addDays } from "@/lib/limits";
import { deleteAccount, exportWorkspace } from "@/server/account";
import { createOrder, handlePaymentNotification } from "@/server/billing";
import { setClock } from "@/server/clock";
import { closePool, db } from "@/server/db";
import { JOBS } from "@/server/jobs";
import { createPiece, getPieceDetail, listPieces, ownerComment, publishDraft, saveDraft } from "@/server/pieces";
import { createProject, deleteProject, renameProject } from "@/server/projects";
import { createReviewLink } from "@/server/review";
import { storage } from "@/server/storage";
import { ensureWorkspace, loadAccess } from "@/server/workspace";
import { reviewFixture } from "./fixtures";
import { file, makeOwner, png, resetClock, sql } from "./helpers";

afterAll(closePool);
afterEach(() => { resetClock(); });

describe("una cuenta, un espacio, una prueba", () => {
  it("el alta repetida y simultánea no recrea espacios ni pruebas", async () => {
    const userId = randomUUID();
    await db.q(`insert into "user"(id, name, email, "emailVerified") values ($1,'x',$2,true)`, [userId, `race-${userId}@ejemplo.test`]);
    const r = await Promise.all(Array.from({ length: 10 }, () => ensureWorkspace(userId)));
    expect(new Set(r.map((w) => w.id)).size).toBe(1);
    expect((await sql("select count(*)::int n from workspaces where owner_user_id = $1", [userId]))[0].n).toBe(1);
    expect((await sql("select count(*)::int n from access_periods where workspace_id = $1 and kind = 'trial'", [r[0].id]))[0].n).toBe(1);
    expect((await sql("select count(*)::int n from analytics_events where workspace_id = $1 and name = 'trial_started'", [r[0].id]))[0].n).toBe(1);
  });
});

describe("caducidad de la prueba: escritura bloqueada; lectura, exportación, renovación y eliminación disponibles", () => {
  it("con reloj controlado", async () => {
    const t0 = new Date("2026-05-01T10:00:00Z");
    setClock(t0);
    const o = await makeOwner("caduca");
    const project = await createProject(o.ws, "Cliente");
    const piece = await createPiece(o.ws, project, { title: "P", body: "Texto", alt: "", file: file(await png(), "a.png", "image/png") });
    await publishDraft(o.ws.id, piece);
    const v1 = (await getPieceDetail(o.ws.id, piece)).piece.published_version_id!;
    const link = await createReviewLink(o.ws, project);
    expect(link.token).toBeTruthy();

    const trial = await loadAccess(o.ws.id, addDays(t0, 6));
    expect([trial.tier, trial.writable]).toEqual(["trial", true]);
    setClock(addDays(t0, 8));
    const a = await loadAccess(o.ws.id);
    expect([a.tier, a.writable]).toEqual(["expired", false]);
    expect(a.graceEndsAt).toEqual(addDays(t0, 37)); // 7 de prueba + 30 de lectura/exportación

    const blocked = { code: "access_expired" };
    await expect(createProject(o.ws, "Nuevo")).rejects.toMatchObject(blocked);
    await expect(renameProject(o.ws.id, project, "Otro")).rejects.toMatchObject(blocked);
    await expect(createPiece(o.ws, project, { title: "Nueva", body: "x", alt: "" })).rejects.toMatchObject(blocked);
    await expect(saveDraft(o.ws, piece, { body: "cambio", alt: "", image: "keep" })).rejects.toMatchObject(blocked);
    await expect(ownerComment(o.ws, piece, v1, "respuesta")).rejects.toMatchObject(blocked);
    await expect(createReviewLink(o.ws, project)).rejects.toMatchObject(blocked);
    // las reglas también viven en la base de datos (aunque el servidor se saltara su comprobación)
    await expect(db.q("insert into projects(workspace_id, name) values ($1,'x')", [o.ws.id])).rejects.toMatchObject(blocked);
    await expect(db.q("insert into pieces(workspace_id, project_id, title) values ($1,$2,'x')", [o.ws.id, project])).rejects.toMatchObject(blocked);

    // lectura y exportación siguen funcionando
    expect((await listPieces(o.ws.id, project)).length).toBe(1);
    const exp = await exportWorkspace(o.ws, "http://localhost");
    expect(exp.piezas).toHaveLength(1);
    expect(exp.versiones[0]).toMatchObject({ body: "Texto", state: "published" });
    expect(exp.archivos).toHaveLength(1);
    expect(exp.acceso).toMatchObject({ nivel: "expired" });

    // renovar vuelve a habilitar la escritura
    const { orderId } = await createOrder(o.ws, o.userId);
    const id = (await sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,'approved',$2,'MXN','1000001') returning id", [orderId, PLAN.priceCents]))[0].id;
    await handlePaymentNotification(String(id), "r");
    expect((await loadAccess(o.ws.id)).tier).toBe("paid");
    await expect(createProject(o.ws, "Nuevo")).resolves.toBeTruthy();
  });

  it("vencido todavía se puede eliminar un proyecto", async () => {
    const t0 = new Date("2026-05-01T10:00:00Z");
    setClock(t0);
    const o = await makeOwner("elimina");
    const project = await createProject(o.ws, "Cliente");
    setClock(addDays(t0, 9));
    await expect(deleteProject(o.ws.id, project, "Cliente")).resolves.toBeUndefined();
  });
});

describe("eliminación de cuenta", () => {
  async function account() {
    const o = await makeOwner("borra");
    const p = await createProject(o.ws, "Cliente");
    const piece = await createPiece(o.ws, p, { title: "P", body: "t", alt: "", file: file(await png(), "a.png", "image/png") });
    await publishDraft(o.ws.id, piece);
    const link = await createReviewLink(o.ws, p);
    await db.q(`insert into "session"(id, token, "expiresAt", "updatedAt", "userId") values ($1,$2, now() + interval '1 day', now(), $3)`, [randomUUID(), randomUUID(), o.userId]);
    const { orderId } = await createOrder(o.ws, o.userId);
    return { ...o, p, link, orderId };
  }
  const dir = (wsId: string) => path.join(process.env.STORAGE_DIR!, wsId);

  it("revoca sesiones y enlaces, elimina contenido y archivos, y conserva solo transacciones sin vínculo al espacio", async () => {
    const a = await account();
    expect(fs.readdirSync(dir(a.ws.id))).toHaveLength(1);
    const r = await deleteAccount(a.userId);
    expect(r.filesLeft).toBe(0);
    const n = async (q: string, p: unknown[]) => (await sql(q, p))[0].n;
    expect(await n('select count(*)::int n from "user" where id = $1', [a.userId])).toBe(0);
    expect(await n('select count(*)::int n from "session" where "userId" = $1', [a.userId])).toBe(0);
    expect(await n("select count(*)::int n from workspaces where id = $1", [a.ws.id])).toBe(0);
    expect(await n("select count(*)::int n from projects where workspace_id = $1", [a.ws.id])).toBe(0);
    expect(await n("select count(*)::int n from review_links where workspace_id = $1", [a.ws.id])).toBe(0);
    expect(await n("select count(*)::int n from storage_objects where workspace_id = $1", [a.ws.id])).toBe(0);
    expect(fs.existsSync(dir(a.ws.id)) ? fs.readdirSync(dir(a.ws.id)) : []).toHaveLength(0);
    const order = (await sql("select workspace_id from orders where id = $1", [a.orderId]))[0];
    expect(order.workspace_id).toBeNull();
    expect((await sql("select files_deleted_at from account_deletions order by requested_at desc limit 1"))[0].files_deleted_at).not.toBeNull();
    // el enlace compartido ya no abre nada
    const { openLink } = await import("@/server/review");
    expect(await openLink(a.link.token)).toBeNull();
  });

  it("si el almacenamiento falla, el contenido se borra igual y los archivos quedan en la cola persistente hasta confirmarse", async () => {
    const a = await account();
    const spy = vi.spyOn(storage(), "del").mockRejectedValue(new Error("caído"));
    const r = await deleteAccount(a.userId);
    spy.mockRestore();
    expect(r.filesLeft).toBeGreaterThan(0);
    expect((await sql("select count(*)::int n from projects where workspace_id = $1", [a.ws.id]))[0].n).toBe(0);
    const task = (await sql("select state, attempts from storage_deletions where workspace_id = $1", [a.ws.id]))[0];
    expect(task).toMatchObject({ state: "pending" });
    // los bytes siguen contados hasta que se confirma la eliminación, pero ya no hay espacio al que contarlos: la cuenta no existe
    setClock(new Date(Date.now() + 10 * 60_000)); // vence la espera de reintento
    expect(await JOBS.uploads()).toMatchObject({ deletions: { done: 1 } });
    expect((await sql("select count(*)::int n from storage_deletions where workspace_id = $1", [a.ws.id]))[0].n).toBe(0);
    expect(fs.existsSync(dir(a.ws.id)) ? fs.readdirSync(dir(a.ws.id)) : []).toHaveLength(0);
  });
});

describe("retención de registros técnicos", () => {
  it("housekeeping borra eventos de seguridad de más de 90 días y conserva los recientes", async () => {
    await sql("insert into security_events(kind, at) values ('prueba_vieja', now() - interval '91 days'), ('prueba_reciente', now() - interval '10 days')");
    await JOBS.housekeeping();
    const kinds = (await sql("select kind from security_events where kind like 'prueba_%'")).map((r) => r.kind);
    expect(kinds).toEqual(["prueba_reciente"]);
  });
});

describe("F10 · la exportación es una sola instantánea consistente", () => {
  it("un proyecto borrado a mitad de la lectura (después de leer piezas, antes de leer versiones) no produce un JSON con la pieza sin sus versiones", async () => {
    const x = await reviewFixture();
    const orig = pg.Client.prototype.query as unknown as (...a: unknown[]) => unknown;
    let fired = false;
    vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: unknown, ...a: unknown[]) {
      const first = a[0] as string | { text?: string };
      const text = typeof first === "string" ? first : first?.text ?? "";
      if (!fired && /from piece_versions v left join storage_objects/.test(text)) {
        fired = true; // justo antes de leer las versiones, otra conexión borra el proyecto y confirma
        return sql("delete from projects where id = $1", [x.project]).then(() => orig.apply(this, a));
      }
      return orig.apply(this, a);
    } as never);
    const exp = await exportWorkspace(x.ws, "http://localhost");
    vi.restoreAllMocks();
    expect(fired).toBe(true);
    expect((await sql("select count(*)::int n from projects where id = $1", [x.project]))[0].n).toBe(0); // el borrado sí ocurrió
    // pero la exportación representa un estado real y completo: proyecto, pieza Y su versión
    expect([exp.proyectos.length, exp.piezas.length, exp.versiones.length]).toEqual([1, 1, 1]);
    expect(exp.versiones[0]).toMatchObject({ version_no: 1, state: "published", title: "Pieza" }); // incluye el título versionado (0011)
  });
});
