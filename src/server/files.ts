import { randomUUID } from "node:crypto";
import { OPS } from "@/lib/limits";
import { now } from "./clock";
import { DomainError } from "./errors";
import { env } from "./env";
import { db, tx, type Q } from "./db";
import { logSecurity } from "./security";
import { storage } from "./storage";

export type Reserved = { id: string; key: string };

// CICLO DE UN ARCHIVO (misma semántica para el driver local y el remoto):
//  1) Registro durable ANTES del I/O: la fila "reserved" (cuenta los bytes de forma atómica).
//  2) Escritura en almacenamiento.  3) written_at (durable): el archivo terminó de escribirse.
//  4) La pieza/versión lo marca "ready" en su propia transacción.
// Ninguna fila de storage_objects desaparece sin dejar, en la MISMA transacción, una tarea en storage_deletions
// (trigger de 0007), salvo que el borrado del archivo ya esté confirmado. Los bytes del espacio se liberan solo cuando
// la tarea confirma la eliminación. Las claves son aleatorias y no se reutilizan: una tarea vieja no toca archivos nuevos.

export const setDeleteReason = (t: Q, reason: string) => t.q("select set_config('vb.delete_reason', $1, true)", [reason]);
const confirmDeleted = (t: Q, id: string) => t.q("select set_config('vb.file_confirmed_deleted', $1, true)", [id]);

export async function reserveObject(wsId: string, img: { mime: string; width: number; height: number }, buf: Buffer): Promise<Reserved> {
  // Beta sobre infraestructura gratuita compartida: tope GLOBAL de bytes (STORAGE_GLOBAL_CAP_BYTES). Aproximado a propósito (sin
  // bloqueo global): el margen del tope absorbe subidas simultáneas; el tope por cuenta sigue aplicándose de forma atómica en la base.
  const cap = env().storageCap;
  if (cap !== undefined) {
    const used = Number((await db.one<{ n: number }>("select coalesce(sum(bytes), 0)::float8 n from storage_objects"))?.n ?? 0);
    if (used + buf.length > cap) throw new DomainError("capacity_full", 507);
  }
  const key = `${wsId}/${randomUUID()}`;
  const row = await tx((t) =>
    t.one<{ id: string }>(
      "insert into storage_objects(workspace_id, storage_key, bytes, mime, width, height) values ($1,$2,$3,$4,$5,$6) returning id",
      [wsId, key, buf.length, img.mime, img.width, img.height],
    ),
  );
  const id = row!.id;
  try {
    await storage().put(key, buf, img.mime);
  } catch {
    // No sabemos si quedó algo a medias (un timeout puede perder la respuesta de una escritura que SÍ terminó): la baja
    // deja una tarea con espera y se borra con reintentos. Si la reserva ya no existía (la limpieza de reservas
    // abandonadas la dio de baja y su tarea ya se procesó, o está EN VUELO, con el archivo aún ausente), dropReservation
    // no deja nada nuevo: por eso se registra una necesidad de borrado NUEVA (avanza la generación), con la misma espera
    // de subida en vuelo. Un DELETE anterior ya no puede darla por resuelta.
    await dropReservation(id, "upload_failed");
    await registerDeletionNeed(wsId, key, "upload_failed_unconfirmed", OPS.inflightUploadMinutes);
    throw new DomainError("storage_unavailable", 503);
  }
  const written = await db.q("update storage_objects set written_at = $2 where id = $1 and status = 'reserved' returning id", [id, now()]);
  if (!written.length) {
    // La reserva desapareció mientras se escribía (cuenta borrada, limpieza). Su baja dejó una tarea, pero esa tarea pudo
    // procesarse (o seguir EN VUELO) ANTES de que este archivo existiera: un DELETE iniciado antes de la escritura no acredita
    // su eliminación. Se registra una necesidad NUEVA (avanza la generación aunque la tarea esté reclamada) ANTES de
    // intentar borrar; si el borrado se confirma se cierra SOLO esa generación. La respuesta tardía del DELETE anterior
    // no puede retirarla (processDeletions comprueba generación y token).
    const gen = await registerDeletionNeed(wsId, key, "late_upload", 0);
    try {
      await storage().del(key);
      await db.q("delete from storage_deletions where storage_key = $1 and generation = $2", [key, gen]);
    } catch { /* queda la tarea: processDeletions lo reintenta con espera creciente */ }
    throw new DomainError("storage_unavailable", 503);
  }
  return { id, key };
}

// Registra una necesidad de borrado NUEVA para la clave (atómico, una sola sentencia). Si ya existe una tarea —aunque esté
// reclamada o en vuelo— AVANZA su generación y libera el lease/token anteriores: el trabajo nuevo queda elegible según
// `waitMinutes` y ningún worker anterior puede cerrarlo ni reprogramarlo. Los bytes de la tarea original se conservan (se
// liberan cuando se confirme el borrado del archivo); una tarea nueva lleva 0 bytes. Devuelve la generación vigente.
export async function registerDeletionNeed(wsId: string, key: string, reason: string, waitMinutes: number): Promise<number> {
  const r = await db.one<{ generation: string }>(
    `insert into storage_deletions(storage_key, workspace_id, bytes, reason, not_before, next_attempt_at)
     values ($1, $2, 0, $3, vb_now() + make_interval(mins => $4::int), vb_now() + make_interval(mins => $4::int))
     on conflict (storage_key) do update set
       generation = storage_deletions.generation + 1, claim_token = null, lease_until = null,
       state = 'pending', attempts = 0, last_error = null, reason = excluded.reason,
       not_before = excluded.not_before, next_attempt_at = excluded.next_attempt_at, updated_at = now()
     returning generation`,
    [key, wsId, reason, waitMinutes],
  );
  return Number(r!.generation);
}

async function dropReservation(id: string, reason: string) {
  await tx(async (t) => {
    await setDeleteReason(t, reason);
    await t.q("delete from storage_objects where id = $1 and status = 'reserved'", [id]);
  });
}

// Cancela una reserva cuyo archivo ya se escribió por completo (p. ej. falló la transacción de la pieza).
export async function cancelObject(id: string) {
  const o = await db.one<{ storage_key: string }>("select storage_key from storage_objects where id = $1 and status = 'reserved'", [id]);
  if (!o) return;
  let confirmed = false;
  try { await storage().del(o.storage_key); confirmed = true; } catch { /* queda la tarea */ }
  await tx(async (t) => {
    if (confirmed) await confirmDeleted(t, id); else await setDeleteReason(t, "cancelled_upload");
    await t.q("delete from storage_objects where id = $1 and status = 'reserved'", [id]);
  });
}

// Da de baja los archivos "ready" que ninguna versión referencia: cada baja deja su tarea de borrado.
export async function gcObjects(wsId: string, t: Q) {
  await setDeleteReason(t, "unreferenced");
  await t.q(
    `delete from storage_objects o where o.workspace_id = $1 and o.status = 'ready'
        and not exists (select 1 from piece_versions v where v.image_object_id = o.id)`,
    [wsId],
  );
}

// Reservas abandonadas (la transacción de la pieza nunca llegó): se dan de baja y la tarea limpia el archivo.
export async function abandonStaleReservations(): Promise<number> {
  const cutoff = new Date(now().getTime() - OPS.abandonedUploadMinutes * 60_000);
  return tx(async (t) => {
    await setDeleteReason(t, "abandoned_upload");
    return (await t.q("delete from storage_objects where status = 'reserved' and created_at < $1 returning id", [cutoff])).length;
  });
}

export type DeletionReport = { claimed: number; done: number; failed: number; permanentlyFailed: number; superseded: number };
const errClass = (e: unknown) => String((e as Error)?.message ?? e).replace(/[^\w .:-]/g, "").slice(0, 80) || "error";

// Procesa tareas vencidas con arrendamiento (varios workers no se pisan; un lease abandonado se recupera). Idempotente:
// archivo ausente = resuelto PARA ESA GENERACIÓN. Fallo transitorio → reintento con espera creciente; tras N intentos queda
// "failed", visible para operación (nunca se descarta en silencio). Cada ejecución está acotada.
// El worker conserva la generación y el token de lo que reclamó y SOLO puede cerrarlo o reprogramarlo si siguen vigentes:
// si mientras hacía I/O alguien registró una necesidad nueva (generación mayor), su resultado se descarta y el trabajo nuevo
// queda intacto y elegible (superseded). La transacción no se mantiene abierta durante la llamada al almacenamiento.
export async function processDeletions(o: { wsId?: string; limit?: number } = {}): Promise<DeletionReport> {
  const n = now();
  const claimed = await db.q<{ id: string; storage_key: string; workspace_id: string | null; attempts: number; generation: string; claim_token: string }>(
    `update storage_deletions set lease_until = $1, claim_token = gen_random_uuid(), attempts = attempts + 1, updated_at = now()
      where id in (select id from storage_deletions
                    where state = 'pending' and not_before <= vb_now() and next_attempt_at <= vb_now() and (lease_until is null or lease_until < vb_now())
                      ${o.wsId ? "and workspace_id = $3" : ""}
                    order by next_attempt_at, id limit $2 for update skip locked)
      returning id, storage_key, workspace_id, attempts, generation, claim_token`,
    [new Date(n.getTime() + OPS.reconcileLeaseMinutes * 60_000), o.limit ?? OPS.deletionBatch, ...(o.wsId ? [o.wsId] : [])],
  );
  const r: DeletionReport = { claimed: claimed.length, done: 0, failed: 0, permanentlyFailed: 0, superseded: 0 };
  for (const task of claimed) {
    try {
      // Nunca se borra un archivo que una fila viva todavía referencia (no debería ocurrir con claves únicas).
      if (await db.one("select 1 x from storage_objects where storage_key = $1", [task.storage_key])) throw new Error("live_object_with_same_key");
      await storage().del(task.storage_key);
      // Cierre CONDICIONAL: solo si la generación y el token siguen siendo los reclamados (el trigger libera los bytes).
      const closed = await db.q("delete from storage_deletions where id = $1 and generation = $2 and claim_token = $3 returning id", [task.id, task.generation, task.claim_token]);
      if (closed.length) r.done++; else r.superseded++;
    } catch (e) {
      const permanent = task.attempts >= OPS.deletionMaxAttempts || (e as Error).message === "live_object_with_same_key";
      const waitMin = Math.min(6 * 60, 2 ** Math.min(task.attempts, 9));
      // Reprogramación CONDICIONAL: no pisa el trabajo nuevo de una generación posterior ni el lease de otro worker.
      const upd = await db.q(
        `update storage_deletions set state = $4, last_error = $5, lease_until = null, claim_token = null, next_attempt_at = $6, updated_at = now()
          where id = $1 and generation = $2 and claim_token = $3 returning id`,
        [task.id, task.generation, task.claim_token, permanent ? "failed" : "pending", errClass(e), new Date(n.getTime() + waitMin * 60_000)],
      );
      if (!upd.length) { r.superseded++; continue; }
      r.failed++;
      if (permanent) {
        r.permanentlyFailed++;
        await logSecurity("storage_delete_failed_permanent", { detail: { task: task.id, attempts: task.attempts } });
      }
    }
  }
  return r;
}

// Estado operativo de la cola (sin claves ni datos privados).
export async function deletionQueueStats() {
  return (await db.one<{ pending: number; due: number; failed: number; oldest_minutes: number | null }>(
    `select count(*) filter (where state = 'pending')::int pending,
            count(*) filter (where state = 'pending' and not_before <= vb_now() and next_attempt_at <= vb_now())::int due,
            count(*) filter (where state = 'failed')::int failed,
            (extract(epoch from (vb_now() - min(created_at) filter (where state = 'pending'))) / 60)::int oldest_minutes
       from storage_deletions`,
  ))!;
}

// Reintento manual de tareas "failed" (operación): vuelven a la cola con el contador a cero.
export async function retryFailedDeletions(): Promise<number> {
  return (await db.q("update storage_deletions set state = 'pending', attempts = 0, next_attempt_at = now(), last_error = null, claim_token = null, lease_until = null where state = 'failed' returning id")).length;
}

export const ownerObject = (wsId: string, id: string) =>
  db.one<{ storage_key: string; mime: string; bytes: number }>(
    "select storage_key, mime, bytes from storage_objects where id = $1 and workspace_id = $2 and status = 'ready'",
    [id, wsId],
  );
