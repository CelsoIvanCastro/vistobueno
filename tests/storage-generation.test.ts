import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { OPS } from "@/lib/limits";
import { setClock } from "@/server/clock";
import { closePool } from "@/server/db";
import { abandonStaleReservations, processDeletions, registerDeletionNeed, reserveObject } from "@/server/files";
import { storage } from "@/server/storage";
import { makeOwner, png, resetClock, sql } from "./helpers";

afterAll(closePool);
afterEach(() => { resetClock(); vi.restoreAllMocks(); });

const MIN = 60_000;
const meta = { mime: "image/png", width: 64, height: 64 };
const files = (wsId: string) => { const d = path.join(process.env.STORAGE_DIR!, wsId); return fs.existsSync(d) ? fs.readdirSync(d) : []; };
const bytes = async (wsId: string) => Number((await sql("select storage_bytes from workspaces where id = $1", [wsId]))[0].storage_bytes);
const tasks = (wsId: string) => sql("select generation, state, attempts, reason, last_error, bytes, claim_token, lease_until, next_attempt_at, not_before from storage_deletions where workspace_id = $1 order by created_at", [wsId]);

// Barrera reutilizable: `wait()` se queda esperando hasta `open()`; `reached` avisa que alguien llegó a la barrera.
function barrier() {
  let open!: () => void; let hit!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const reached = new Promise<void>((r) => { hit = r; });
  return { wait: async () => { hit(); await gate; }, open, reached };
}

// Prepara el escenario de la revisión: una reserva cuyo PUT sigue pendiente, que caduca, y cuya tarea ya espera a un worker.
async function setup(label: string) {
  const o = await makeOwner(label);
  const s = storage();
  const realPut = s.put.bind(s);
  const realDel = s.del.bind(s);
  const putBarrier = barrier();
  return { o, s, realPut, realDel, putBarrier };
}

describe("G03 · una respuesta de DELETE anterior no puede retirar la obligación de borrado nueva", () => {
  it("intercalado EXACTO: DELETE en vuelo (archivo ausente) → el PUT escribe el archivo y pierde su respuesta → llega la respuesta antigua → la obligación sigue; una ejecución posterior borra el archivo REAL y cierra el trabajo", async () => {
    const { o, s, realPut, realDel, putBarrier } = await setup("g03-exacto");
    // PUT: termina de escribir en disco, pero su respuesta se pierde (timeout)
    vi.spyOn(s, "put").mockImplementation(async (k, d, m) => { await putBarrier.wait(); await realPut(k, d, m); throw new Error("timeout de respuesta"); });
    // DELETE: se ejecuta de verdad (archivo ausente → ok) pero su RESPUESTA llega tarde
    const delBarrier = barrier();
    let hold = false;
    vi.spyOn(s, "del").mockImplementation(async (k) => { await realDel(k); if (hold) await delBarrier.wait(); });

    const upload = reserveObject(o.ws.id, meta, await png()).catch((e) => e);
    await putBarrier.reached; // 1) la reserva existe y el PUT sigue pendiente
    const t0 = new Date();
    setClock(new Date(t0.getTime() + 31 * MIN));
    expect(await abandonStaleReservations()).toBeGreaterThanOrEqual(1); // la reserva caduca: tarea de generación 1 (con los bytes)
    const first = (await tasks(o.ws.id))[0];
    expect([Number(first.generation), first.state]).toEqual([1, "pending"]);
    const owed = await bytes(o.ws.id);
    expect(owed).toBeGreaterThan(0);

    setClock(new Date(t0.getTime() + 31 * MIN + (OPS.inflightUploadMinutes + 1) * MIN));
    hold = true;
    const worker = processDeletions({ wsId: o.ws.id }); // 2) el worker reclama la generación 1 y hace DELETE (el archivo aún no existe)...
    await delBarrier.reached; // ...y su respuesta queda retenida

    putBarrier.open(); // 3) el PUT escribe el archivo y pierde su respuesta
    expect(await upload).toMatchObject({ code: "storage_unavailable" });
    expect(files(o.ws.id)).toHaveLength(1); // el archivo FÍSICO existe
    // 4) la compensación encontró la tarea EN VUELO: avanzó la generación y liberó el lease/token del worker anterior
    const mid = (await tasks(o.ws.id))[0];
    expect(Number(mid.generation)).toBe(2);
    expect(mid).toMatchObject({ state: "pending", claim_token: null, lease_until: null, reason: "upload_failed_unconfirmed" });

    hold = false;
    delBarrier.open(); // 5) llega la respuesta del DELETE anterior
    expect(await worker).toMatchObject({ claimed: 1, done: 0, superseded: 1 }); // no cierra lo que ya no es suyo
    // la obligación nueva SIGUE (antes: archivo=1, tareas=0, bytes=0 y la limpieza siguiente no reclamaba nada)
    const after = await tasks(o.ws.id);
    expect(after).toHaveLength(1);
    expect(Number(after[0].generation)).toBe(2);
    expect(files(o.ws.id)).toHaveLength(1);
    expect(await bytes(o.ws.id)).toBe(owed); // los bytes siguen contados mientras el archivo exista

    // 6) una ejecución posterior (pasada la espera de subida en vuelo) elimina el archivo y cierra el trabajo
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 0 }); // todavía dentro de la espera
    setClock(new Date(t0.getTime() + 31 * MIN + 2 * (OPS.inflightUploadMinutes + 1) * MIN));
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 1, done: 1, superseded: 0 });
    expect(files(o.ws.id)).toHaveLength(0); // comprobado en el almacenamiento, no solo en filas
    expect(await tasks(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("variante: el PUT SÍ responde bien pero la reserva ya no existe y el borrado compensatorio falla mientras el DELETE anterior sigue en vuelo", async () => {
    const { o, s, realPut, realDel, putBarrier } = await setup("g03-late");
    vi.spyOn(s, "put").mockImplementation(async (k, d, m) => { await putBarrier.wait(); await realPut(k, d, m); }); // responde bien
    const delBarrier = barrier();
    let phase: "worker" | "compensation" | "ok" = "worker";
    vi.spyOn(s, "del").mockImplementation(async (k) => {
      if (phase === "compensation") throw new Error("almacenamiento caído"); // el borrado inmediato de la compensación falla
      await realDel(k);
      if (phase === "worker") await delBarrier.wait();
    });
    const upload = reserveObject(o.ws.id, meta, await png()).catch((e) => e);
    await putBarrier.reached;
    const t0 = new Date();
    setClock(new Date(t0.getTime() + 31 * MIN));
    await abandonStaleReservations();
    setClock(new Date(t0.getTime() + 31 * MIN + (OPS.inflightUploadMinutes + 1) * MIN));
    const worker = processDeletions({ wsId: o.ws.id });
    await delBarrier.reached;
    phase = "compensation";
    putBarrier.open();
    expect(await upload).toMatchObject({ code: "storage_unavailable" }); // la escritura tardía terminó y su compensación falló
    expect(files(o.ws.id)).toHaveLength(1);
    expect(Number((await tasks(o.ws.id))[0].generation)).toBe(2);
    phase = "ok";
    delBarrier.open();
    expect(await worker).toMatchObject({ done: 0, superseded: 1 });
    expect(await tasks(o.ws.id)).toHaveLength(1); // la obligación nueva sobrevive...
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ done: 1 }); // ...y se cumple: el archivo se borra de verdad
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("worker muerto/reinicio: el lease de un worker que nunca responde NO bloquea la generación nueva, y su respuesta tardía no cierra nada", async () => {
    const { o, s, realPut, realDel, putBarrier } = await setup("g03-reinicio");
    vi.spyOn(s, "put").mockImplementation(async (k, d, m) => { await putBarrier.wait(); await realPut(k, d, m); throw new Error("timeout de respuesta"); });
    const zombie = barrier();
    let calls = 0;
    vi.spyOn(s, "del").mockImplementation(async (k) => { calls++; await realDel(k); if (calls === 1) await zombie.wait(); }); // el 1.er worker "muere": nunca termina
    const upload = reserveObject(o.ws.id, meta, await png()).catch((e) => e);
    await putBarrier.reached;
    const t0 = new Date();
    setClock(new Date(t0.getTime() + 31 * MIN));
    await abandonStaleReservations();
    setClock(new Date(t0.getTime() + 31 * MIN + (OPS.inflightUploadMinutes + 1) * MIN));
    const w1 = processDeletions({ wsId: o.ws.id });
    await zombie.reached;
    expect((await tasks(o.ws.id))[0].lease_until).not.toBeNull(); // lease vigente del worker 1
    putBarrier.open();
    await upload;
    // la generación 2 es elegible aunque el lease antiguo seguiría vigente 10 min: un worker NUEVO (tras reinicio) la procesa ya
    setClock(new Date(t0.getTime() + 31 * MIN + 2 * (OPS.inflightUploadMinutes + 1) * MIN));
    expect(await processDeletions({ wsId: o.ws.id })).toMatchObject({ claimed: 1, done: 1 });
    expect(files(o.ws.id)).toHaveLength(0);
    expect(await tasks(o.ws.id)).toHaveLength(0);
    const bytesAfter = await bytes(o.ws.id);
    expect(bytesAfter).toBe(0);
    // el worker 1 "revive" y responde: no hay nada que cerrar y no se liberan bytes dos veces
    zombie.open();
    expect(await w1).toMatchObject({ claimed: 1, done: 0, superseded: 1 });
    expect(await bytes(o.ws.id)).toBe(0);
  });

  it("un error tardío del worker anterior NO pisa la reprogramación del trabajo nuevo (error persistente + generación nueva)", async () => {
    const o = await makeOwner("g03-error");
    const s = storage();
    const failing = barrier();
    vi.spyOn(s, "del").mockImplementation(async () => { await failing.wait(); throw new Error("fallo del almacenamiento"); });
    // tarea heredada de la generación 1, vencida
    const key = `${o.ws.id}/${randomUUID()}`;
    await sql("insert into storage_deletions(storage_key, workspace_id, bytes, reason, not_before, next_attempt_at) values ($1,$2,500,'prueba', now() - interval '1 hour', now() - interval '1 hour')", [key, o.ws.id]);
    await sql("update workspaces set storage_bytes = 500 where id = $1", [o.ws.id]);
    const w1 = processDeletions({ wsId: o.ws.id });
    await failing.reached;
    // mientras el worker 1 espera, se registra una necesidad nueva (otra escritura tardía)
    const gen = await registerDeletionNeed(o.ws.id, key, "late_upload", 0);
    expect(gen).toBe(2);
    failing.open(); // el worker 1 recibe SU error con la generación vieja
    expect(await w1).toMatchObject({ claimed: 1, failed: 0, superseded: 1 });
    const t = (await tasks(o.ws.id))[0];
    expect(Number(t.generation)).toBe(2);
    expect(t).toMatchObject({ state: "pending", attempts: 0, reason: "late_upload" }); // intacta: sin backoff del error ajeno
    expect(new Date(t.next_attempt_at).getTime()).toBeLessThanOrEqual(Date.now() + 1000); // sigue elegible ya
    // error persistente de la generación nueva: reintentos acotados hasta "failed"; una compensación posterior lo reactiva
    let ts = Date.now();
    for (let i = 0; i < OPS.deletionMaxAttempts + 2; i++) { ts += 7 * 60 * MIN; setClock(new Date(ts)); const r = processDeletions({ wsId: o.ws.id }); failing.open(); await r; }
    expect((await tasks(o.ws.id))[0]).toMatchObject({ state: "failed" });
    expect(await bytes(o.ws.id)).toBe(500); // nunca se libera lo que no se confirmó
    expect(await registerDeletionNeed(o.ws.id, key, "late_upload", 0)).toBe(3);
    expect((await tasks(o.ws.id))[0]).toMatchObject({ state: "pending", attempts: 0 });
  });

  it("registrar una necesidad para una clave sin tarea crea la generación 1 con 0 bytes; dos workers concurrentes no procesan la misma generación", async () => {
    const o = await makeOwner("g03-dos");
    const key = `${o.ws.id}/${randomUUID()}`;
    expect(await registerDeletionNeed(o.ws.id, key, "late_upload", 0)).toBe(1);
    const t1 = (await tasks(o.ws.id))[0];
    expect([Number(t1.bytes), t1.state]).toEqual([0, "pending"]);
    const del = vi.spyOn(storage(), "del");
    const [a, b] = await Promise.all([processDeletions({ wsId: o.ws.id }), processDeletions({ wsId: o.ws.id })]);
    expect(a.claimed + b.claimed).toBe(1);
    expect(a.done + b.done).toBe(1);
    expect(del).toHaveBeenCalledTimes(1);
  });
});
