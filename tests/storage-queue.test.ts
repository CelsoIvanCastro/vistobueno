import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { OPS } from "@/lib/limits";
import { setClock } from "@/server/clock";
import { closePool } from "@/server/db";
import { abandonStaleReservations, deletionQueueStats, processDeletions, reserveObject } from "@/server/files";
import { JOBS } from "@/server/jobs";
import { makeFsStorage, makeSupabaseStorage, storage } from "@/server/storage";
import { makeOwner, png, resetClock, sql, useEnv } from "./helpers";

afterAll(closePool);
afterEach(() => { resetClock(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const meta = { mime: "image/png", width: 64, height: 64 };
const files = (wsId: string) => { const d = path.join(process.env.STORAGE_DIR!, wsId); return fs.existsSync(d) ? fs.readdirSync(d) : []; };
const bytes = async (wsId: string) => Number((await sql("select storage_bytes from workspaces where id = $1", [wsId]))[0].storage_bytes);
const tasks = (wsId: string) => sql("select state, attempts, reason, last_error, not_before from storage_deletions where workspace_id = $1 order by created_at", [wsId]);
const MIN = 60_000;

describe("R5 · una subida tardía no deja un archivo sin seguimiento", () => {
  it("escenario original: subida detenida → reserva limpiada → escritura completa → borrado compensatorio falla → almacenamiento recuperado → limpieza", async () => {
    const o = await makeOwner("tardia");
    const s = storage();
    const realPut = s.put.bind(s);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(s, "put").mockImplementation(async (k, d, m) => { entered(); await gate; return realPut(k, d, m); });
    const upload = reserveObject(o.ws.id, meta, await png()).catch((e) => e);
    await started; // la reserva existe y la escritura está detenida
    const t0 = new Date();
    setClock(new Date(t0.getTime() + 31 * MIN));
    expect(await abandonStaleReservations()).toBeGreaterThanOrEqual(1); // el trigger deja la tarea EN LA MISMA transacción que borra la fila
    expect((await sql("select count(*)::int n from storage_objects where workspace_id = $1", [o.ws.id]))[0].n).toBe(0);
    expect(await tasks(o.ws.id)).toHaveLength(1);
    // la subida termina; el borrado compensatorio falla
    const del = vi.spyOn(s, "del").mockRejectedValue(new Error("almacenamiento caído"));
    release();
    expect(await upload).toMatchObject({ code: "storage_unavailable" });
    expect(files(o.ws.id)).toHaveLength(1); // el archivo existe y NO se perdió su seguimiento
    expect(await tasks(o.ws.id)).toHaveLength(1);
    expect(await bytes(o.ws.id)).toBeGreaterThan(0); // los bytes siguen contados: nada se declara liberado todavía
    // el archivo YA existe (la escritura terminó): la compensación lo hace elegible de inmediato (no espera la ventana en vuelo).
    // Con el almacenamiento todavía caído el intento falla y queda reprogramado con espera creciente (nunca se pierde)
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 1, failed: 1, done: 0 });
    expect(await tasks(o.ws.id)).toHaveLength(1);
    expect(files(o.ws.id)).toHaveLength(1);
    // se recupera el almacenamiento; pasada la espera la limpieza elimina el archivo REAL
    del.mockRestore();
    setClock(new Date(t0.getTime() + 31 * MIN + (OPS.inflightUploadMinutes + 1) * MIN));
    expect(await JOBS.uploads()).toMatchObject({ deletions: { done: 1 } });
    expect(files(o.ws.id)).toHaveLength(0); // comprobado en el almacenamiento, no solo en la base
    expect(await tasks(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("la tarea original ya se procesó (archivo aún inexistente) y la subida termina DESPUÉS: la compensación deja su propia tarea y el archivo se limpia", async () => {
    const o = await makeOwner("tardia2");
    const s = storage();
    const realPut = s.put.bind(s);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(s, "put").mockImplementation(async (k, d, m) => { entered(); await gate; return realPut(k, d, m); });
    const upload = reserveObject(o.ws.id, meta, await png()).catch((e) => e);
    await started;
    const t0 = new Date();
    setClock(new Date(t0.getTime() + 31 * MIN));
    expect(await abandonStaleReservations()).toBeGreaterThanOrEqual(1);
    // pasada la espera, la limpieza procesa la tarea: el archivo todavía no existe → "resuelta"; los bytes se liberan y la tarea desaparece
    setClock(new Date(t0.getTime() + 31 * MIN + (OPS.inflightUploadMinutes + 1) * MIN));
    expect(await JOBS.uploads()).toMatchObject({ deletions: { done: 1 } });
    expect(await tasks(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
    // la subida detenida termina ahora y el borrado compensatorio falla
    const del = vi.spyOn(s, "del").mockRejectedValue(new Error("almacenamiento caído"));
    release();
    expect(await upload).toMatchObject({ code: "storage_unavailable" });
    expect(files(o.ws.id)).toHaveLength(1); // el archivo tardío existe...
    const t = await tasks(o.ws.id);
    expect(t).toHaveLength(1); // ...pero NO sin seguimiento
    expect(t[0]).toMatchObject({ reason: "late_upload", state: "pending" });
    expect(await bytes(o.ws.id)).toBe(0); // no se contaron bytes extra ni se liberaron dos veces
    // el almacenamiento se recupera: la tarea lo borra
    del.mockRestore();
    setClock(new Date(t0.getTime() + 120 * MIN));
    expect(await JOBS.uploads()).toMatchObject({ deletions: { done: 1 } });
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await tasks(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("F04 · timeout de subida: el archivo se escribe pero la respuesta falla DESPUÉS de que la tarea original ya se procesó → queda una tarea y el archivo se limpia", async () => {
    const o = await makeOwner("timeout");
    const s = storage();
    const realPut = s.put.bind(s);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    // el PUT termina de escribir en disco, pero su respuesta se pierde (timeout)
    vi.spyOn(s, "put").mockImplementation(async (k, d, m) => { entered(); await gate; await realPut(k, d, m); throw new Error("timeout de respuesta"); });
    const upload = reserveObject(o.ws.id, meta, await png()).catch((e) => e);
    await started;
    const t0 = new Date();
    setClock(new Date(t0.getTime() + 31 * MIN));
    expect(await abandonStaleReservations()).toBeGreaterThanOrEqual(1); // la reserva se da de baja mientras el PUT sigue en curso
    setClock(new Date(t0.getTime() + 31 * MIN + (OPS.inflightUploadMinutes + 1) * MIN));
    expect(await JOBS.uploads()).toMatchObject({ deletions: { done: 1 } }); // la tarea ve el archivo AUSENTE y termina
    expect(await tasks(o.ws.id)).toHaveLength(0);
    release();
    expect(await upload).toMatchObject({ code: "storage_unavailable" });
    expect(files(o.ws.id)).toHaveLength(1); // el archivo existe...
    const t = await tasks(o.ws.id);
    expect(t).toHaveLength(1); // ...y ahora SÍ tiene seguimiento (antes: archivo=1, storage_objects=0, storage_deletions=0)
    expect(t[0]).toMatchObject({ reason: "upload_failed_unconfirmed", state: "pending" });
    expect(await bytes(o.ws.id)).toBe(0);
    // tras la espera de subida en vuelo, la limpieza lo elimina del almacenamiento
    expect(await JOBS.uploads()).toMatchObject({ deletions: { claimed: 0 } }); // todavía dentro de la espera
    setClock(new Date(t0.getTime() + 31 * MIN + (OPS.inflightUploadMinutes + 1) * MIN + (OPS.inflightUploadMinutes + 1) * MIN));
    expect(await JOBS.uploads()).toMatchObject({ deletions: { done: 1 } });
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await tasks(o.ws.id)).toHaveLength(0);
  });

  it("subida tardía con el borrado compensatorio exitoso: el archivo se elimina en el acto y no queda ninguna tarea", async () => {
    const o = await makeOwner("tardia3");
    const s = storage();
    const realPut = s.put.bind(s);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(s, "put").mockImplementation(async (k, d, m) => { entered(); await gate; return realPut(k, d, m); });
    const upload = reserveObject(o.ws.id, meta, await png()).catch((e) => e);
    await started;
    setClock(new Date(Date.now() + 31 * MIN));
    await abandonStaleReservations();
    release();
    expect(await upload).toMatchObject({ code: "storage_unavailable" });
    expect(files(o.ws.id)).toHaveLength(0);
    // el borrado compensatorio se confirmó: cierra la necesidad (la única tarea del archivo) y libera sus bytes
    expect(await tasks(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("reinicio entre el fallo y el reintento: el estado vive en la base, no en memoria", async () => {
    const o = await makeOwner("reinicio");
    const r = await reserveObject(o.ws.id, meta, await png());
    await sql("update storage_objects set status = 'ready' where id = $1", [r.id]);
    vi.spyOn(storage(), "del").mockRejectedValue(new Error("caído"));
    await sql("delete from storage_objects where id = $1", [r.id]); // baja (p. ej. proyecto borrado): deja su tarea
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 1, failed: 1, done: 0 });
    vi.restoreAllMocks();
    await closePool(); // "el proceso se reinicia": se pierde toda la memoria
    setClock(new Date(Date.now() + 10 * MIN));
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ done: 1 });
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("doble ejecución de la limpieza y varios workers: nada se procesa dos veces y todo se completa", async () => {
    const o = await makeOwner("doble");
    for (let i = 0; i < 6; i++) {
      const r = await reserveObject(o.ws.id, meta, await png(8 + i, 8 + i));
      await sql("update storage_objects set status = 'ready' where id = $1", [r.id]);
      await sql("delete from storage_objects where id = $1", [r.id]);
    }
    expect(files(o.ws.id)).toHaveLength(6);
    const [a, b] = await Promise.all([processDeletions({ wsId: o.ws.id }), processDeletions({ wsId: o.ws.id })]);
    expect(a.done + b.done).toBe(6);
    expect(a.claimed + b.claimed).toBe(6); // el arrendamiento (skip locked) impide el doble reclamo
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 0 });
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("un objeto ya ausente cuenta como resuelto y libera sus bytes", async () => {
    const o = await makeOwner("ausente");
    const r = await reserveObject(o.ws.id, meta, await png());
    fs.rmSync(path.join(process.env.STORAGE_DIR!, r.key)); // el archivo ya no está
    await sql("update storage_objects set status = 'ready' where id = $1", [r.id]);
    await sql("delete from storage_objects where id = $1", [r.id]);
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ done: 1, failed: 0 });
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("fallo persistente: la tarea se conserva visible (no se descarta), con reintentos acotados; tras corregir se reencola y se completa", async () => {
    const o = await makeOwner("persistente");
    const r = await reserveObject(o.ws.id, meta, await png());
    await sql("update storage_objects set status = 'ready' where id = $1", [r.id]);
    await sql("delete from storage_objects where id = $1", [r.id]);
    vi.spyOn(storage(), "del").mockRejectedValue(new Error("fallo persistente"));
    let t = Date.now();
    for (let i = 0; i < OPS.deletionMaxAttempts + 3; i++) { t += 7 * 60 * MIN; setClock(new Date(t)); await processDeletions({ wsId: o.ws.id }); }
    const [task] = await tasks(o.ws.id);
    expect(task).toMatchObject({ state: "failed", attempts: OPS.deletionMaxAttempts });
    expect(task.last_error).toContain("fallo persistente");
    expect(files(o.ws.id)).toHaveLength(1);
    expect(await bytes(o.ws.id)).toBeGreaterThan(0);
    expect(await deletionQueueStats()).toMatchObject({ failed: expect.any(Number) });
    expect((await sql("select count(*)::int n from security_events where kind = 'storage_delete_failed_permanent'"))[0].n).toBeGreaterThanOrEqual(1);
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 0 }); // no hay bucle: lo fallido no se reclama solo
    vi.restoreAllMocks();
    expect(await JOBS["storage-retry"]()).toMatchObject({ requeued: expect.any(Number) });
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ done: 1 });
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("una tarea vieja no borra un archivo vivo que comparta la clave; queda marcada y el archivo intacto", async () => {
    const o = await makeOwner("clave");
    const live = await reserveObject(o.ws.id, meta, await png());
    await sql("update storage_objects set status = 'ready' where id = $1", [live.id]);
    await sql("insert into storage_deletions(storage_key, workspace_id, bytes, reason) values ($1,$2,10,'tarea_vieja')", [live.key, o.ws.id]);
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ failed: 1, permanentlyFailed: 1 });
    expect(files(o.ws.id)).toHaveLength(1); // el archivo vivo sobrevive
    expect((await tasks(o.ws.id))[0]).toMatchObject({ state: "failed", last_error: "live_object_with_same_key" });
    // y las claves nuevas siempre son distintas (no reutilizables)
    const other = await reserveObject(o.ws.id, meta, await png());
    expect(other.key).not.toBe(live.key);
  });

  it("ventana entre escribir el archivo y registrar su resultado: sin written_at el archivo igualmente se limpia tras la espera", async () => {
    const o = await makeOwner("ventana");
    const key = `${o.ws.id}/00000000-0000-4000-8000-000000000042`;
    await sql("insert into storage_objects(workspace_id, storage_key, bytes, mime) values ($1,$2,100,'image/png')", [o.ws.id, key]);
    fs.mkdirSync(path.join(process.env.STORAGE_DIR!, o.ws.id), { recursive: true });
    fs.writeFileSync(path.join(process.env.STORAGE_DIR!, key), Buffer.from("el proceso murió después de escribir"));
    const t0 = Date.now();
    setClock(new Date(t0 + 31 * MIN));
    expect(await abandonStaleReservations()).toBeGreaterThanOrEqual(1); // (puede haber reservas abandonadas de otras pruebas)
    expect(await tasks(o.ws.id)).toHaveLength(1);
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 0 }); // aún dentro de la ventana de subida en vuelo
    setClock(new Date(t0 + 50 * MIN));
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ done: 1 });
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });
});

describe("R5 · la misma semántica en el driver remoto (Supabase Storage con un fetch falso)", () => {
  it("eliminar un objeto ausente (404) es éxito; un 5xx falla (se reintenta); subir y bajar con clave de servicio solo en el servidor", async () => {
    const restore = await useEnv({ STORAGE_DRIVER: "supabase", SUPABASE_URL: "https://proyecto.supabase.test", SUPABASE_SERVICE_ROLE_KEY: "clave-de-prueba-no-real" });
    try {
      const calls: { method: string; url: string; auth: string | null }[] = [];
      let status = 200;
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        calls.push({ method: init.method ?? "GET", url, auth: new Headers(init.headers).get("authorization") });
        return new Response(status === 200 ? "bytes" : "", { status });
      });
      const s = makeSupabaseStorage();
      const key = "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222";
      await s.put(key, Buffer.from("x"), "image/png");
      expect(calls.at(-1)).toMatchObject({ method: "POST", auth: "Bearer clave-de-prueba-no-real" });
      status = 404;
      await expect(s.del(key)).resolves.toBeUndefined(); // ausente = resuelto
      expect(await s.get(key)).toBeNull();
      status = 503;
      await expect(s.del(key)).rejects.toThrow(/storage del 503/); // transitorio: la cola lo reintenta
      await expect(s.put(key, Buffer.from("x"), "image/png")).rejects.toThrow();
      await expect(s.del("../../etc/passwd")).rejects.toThrow(/invalid storage key/); // claves solo generadas por el servidor
    } finally {
      await restore();
    }
  });

  it("el driver local comparte el contrato: borrar dos veces / ausente no falla", async () => {
    const s = makeFsStorage();
    const key = "11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333";
    await s.put(key, Buffer.from("x"), "image/png");
    await s.del(key);
    await expect(s.del(key)).resolves.toBeUndefined();
    expect(await s.get(key)).toBeNull();
  });
});
