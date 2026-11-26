import { OPS } from "@/lib/limits";
import { now } from "./clock";
import { db, tx } from "./db";
import { env } from "./env";
import { writeDevOutbox, readDevOutbox } from "./mail-outbox";
import { logSecurity } from "./security";

// TRANSPORTE. "sent" = el proveedor ACEPTÓ el mensaje (HTTP 2xx): no implica entrega ni lectura. "stored" = solo en la
// bandeja local de desarrollo (no sale a nadie). "failed" lleva su motivo. Nunca se afirma un envío que no ocurrió.
export type MailResult = { status: "sent" | "stored" | "failed"; reason?: string };
export type Msg = { to: string; subject: string; text: string };
type Transport = (m: Msg) => Promise<MailResult>;

let testTransport: Transport | null = null;
// Doble de proveedor para pruebas (503, timeouts...). No existe en producción.
export function setMailTransportForTests(t: Transport | null) {
  if (env().prod) throw new Error("setMailTransportForTests no está permitido en producción");
  testTransport = t;
}

// Evento de diagnóstico del transporte (sin cuerpo, destinatario ni token: solo escalares).
export type MailEvent = { kind: string; detail?: Record<string, string | number | boolean | null> };

// TRANSPORTE PURO: no toca la base de datos. Puede llamarse mientras se retiene una conexión (el worker lo hace dentro de su
// transacción de envío): antes registraba el fallo con otra conexión del MISMO pool, y con diez workers fallando todos
// retenían una y esperaban otra (interbloqueo del pool). El evento que merece registrarse se DEVUELVE; lo registra el llamador.
export async function sendMailRaw(m: Msg): Promise<{ result: MailResult; event?: MailEvent }> {
  // Barrera de TRANSPORTE de los entornos de pruebas: solo destinos autorizados (MAIL_ALLOWED_RECIPIENTS). No reescribe el destino.
  const allow = env().mailAllow;
  if (allow && !allow.includes(m.to.trim().toLowerCase())) return { result: { status: "failed", reason: "recipient_not_allowed" }, event: { kind: "mail_recipient_denied" } };
  if (testTransport) return { result: await testTransport(m) };
  const e = env();
  if (e.mailConfigured) {
    try {
      const res = await fetch(e.MAIL_API_URL ?? "https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${e.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: e.MAIL_FROM, to: [m.to], subject: m.subject, text: m.text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { result: { status: "sent" } };
      return { result: { status: "failed", reason: `http_${res.status}` }, event: { kind: "mail_failed", detail: { http: res.status } } };
    } catch (err) {
      const timeout = (err as Error)?.name === "TimeoutError";
      return { result: { status: "failed", reason: timeout ? "timeout" : "network" }, event: { kind: "mail_failed", detail: { http: 0, timeout } } };
    }
  }
  if (!e.prod && e.devToolsEnabled) {
    writeDevOutbox(m);
    return { result: { status: "stored" } };
  }
  return { result: { status: "failed", reason: "mail_unconfigured" }, event: { kind: "mail_unconfigured" } };
}

// Para quien NO retiene conexiones (avisos de retención, tickets de soporte): envía y registra el evento.
export async function sendMail(m: Msg): Promise<MailResult> {
  const { result, event } = await sendMailRaw(m);
  if (event) await logSecurity(event.kind, { detail: event.detail });
  return result;
}

// Límite de envíos simultáneos por proceso (ver OPS.mailMaxConcurrentSends). Se espera el turno SIN retener conexión.
let sendLimit: number = OPS.mailMaxConcurrentSends;
let sendActive = 0;
const sendWaiters: Array<() => void> = [];
export function setMailSendConcurrencyForTests(n: number | null) {
  if (env().prod) throw new Error("no permitido en producción");
  sendLimit = n ?? OPS.mailMaxConcurrentSends;
}
async function withSendSlot<T>(fn: () => Promise<T>): Promise<T> {
  while (sendActive >= sendLimit) await new Promise<void>((r) => sendWaiters.push(r));
  sendActive++;
  try { return await fn(); } finally { sendActive--; sendWaiters.shift()?.(); }
}

// Registra un evento DESPUÉS de cerrar la transacción (ya sin conexión retenida) y con espera acotada: el estado del mensaje
// ya está confirmado, así que un fallo o una espera del registro no puede dejar el trabajo abierto ni bloquear al worker.
async function logEventBounded(e: MailEvent) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      logSecurity(e.kind, { detail: e.detail }),
      new Promise<void>((r) => { timer = setTimeout(r, OPS.mailLogWaitMs); }),
    ]);
  } catch { /* observabilidad best-effort */ } finally { clearTimeout(timer); }
}

export const readOutbox = (limit = 20) => (env().devToolsEnabled ? readDevOutbox(limit) : []);

// ───────────── COLA DURABLE (verificación y recuperación) ─────────────
// El registro y la recuperación responden de forma UNIFORME (no revelan qué cuentas existen) y la entrega se hace por
// una tarea persistida: worker con arrendamiento, reintentos acotados con espera creciente y fallos visibles.
// El cuerpo (con el enlace/token) se borra al enviarse, agotar los intentos o expirar.
export type MailKind = "verification" | "password_reset";

export type EnqueueResult = { queued: boolean; reason?: "throttled" | "user_gone" };

// `userId` es la identidad estable del usuario al que pertenece el mensaje (no basta la dirección: otra cuenta creada
// después con el mismo correo es OTRA identidad). El encolado se coordina con la eliminación de la cuenta mediante un
// bloqueo de asesoría POR USUARIO: aquí COMPARTIDO (varios encolados a la vez), allí EXCLUSIVO (deleteAccount). Se revalida
// DENTRO de la transacción protegida, con el bloqueo ya tomado e inmediatamente antes de aceptar el trabajo:
//  · si el borrado se confirmó primero → su marca (deleted_user_ids) ya existe y no se crea el mensaje;
//  · si el encolado se confirmó primero → el borrado espera, y luego cancela el mensaje pendiente (y borra su cuerpo).
// (La verificación del registro se encola mientras Better Auth aún no confirma la fila del usuario: por eso la prueba de
// existencia de la fila solo se exige a la recuperación; la de ESE mensaje se repite por id justo antes de enviar.)
export async function enqueueMail(m: Msg & { kind: MailKind; ttlMinutes: number; userId: string }): Promise<EnqueueResult> {
  // Tope por destinatario y tipo (3/hora): un tercero no puede llenar una bandeja ajena. Respuesta pública idéntica.
  // La cuenta y el alta son UNA reserva atómica: un bloqueo de asesoría por (tipo, destinatario) serializa las
  // solicitudes simultáneas del mismo destinatario (sin él, N peticiones leían "0 en la última hora" a la vez).
  const to = m.to.toLowerCase();
  const queued = await tx(async (t): Promise<EnqueueResult> => {
    // 1.º el bloqueo del usuario (orden fijo: usuario → destinatario+tipo) y 2.º la revalidación, ya dentro del bloqueo.
    await t.q("select pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [`mailuser:${m.userId}`]);
    if (await t.one("select 1 x from deleted_user_ids where user_id = $1", [m.userId])) return { queued: false, reason: "user_gone" };
    if (m.kind === "password_reset" && !(await t.one('select 1 x from "user" where id = $1', [m.userId]))) return { queued: false, reason: "user_gone" };
    await t.q("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`mail:${m.kind}:${to}`]);
    const r = await t.one<{ n: number }>(
      "select count(*)::int n from outbound_mail where to_email = $1 and kind = $2 and created_at > $3",
      [to, m.kind, new Date(now().getTime() - 3_600_000)],
    );
    if ((r?.n ?? 0) >= 3) return { queued: false, reason: "throttled" };
    await t.q(
      "insert into outbound_mail(kind, to_email, user_id, subject, body, expires_at, next_attempt_at) values ($1,$2,$3,$4,$5,$6,$7)",
      [m.kind, to, m.userId, m.subject, m.text, new Date(now().getTime() + m.ttlMinutes * 60_000), now()],
    );
    return { queued: true };
  });
  if (!queued.queued) {
    await logSecurity(queued.reason === "user_gone" ? "mail_user_gone" : "mail_throttled", { detail: { kind: m.kind } });
    return queued;
  }
  kick();
  return queued;
}

// Intento inmediato, SOLO dentro de una petición de Next (después de responder). Fuera de ella (pruebas, CLI) no hace
// nada: el worker (job "mail") recoge la tarea.
function kick() {
  import("next/server")
    .then(({ after }) => { try { after(() => processMailQueue({ limit: 5 }).then(() => undefined)); } catch { /* sin contexto de petición */ } })
    .catch(() => {});
}

// Una verificación se encola mientras el alta del usuario aún no es visible: margen para que Better Auth confirme.
const MAIL_USER_GRACE_SECONDS = 120;

export type MailReport = { claimed: number; sent: number; stored: number; retried: number; permanentlyFailed: number; expired: number };

type Claimed = { id: string; to_email: string; user_id: string | null; subject: string; body: string; attempts: number; claim_token: string };
type Outcome = "skipped" | "cancelled" | "released" | "sent" | "stored" | "failed" | "retried" | "errored";

// Reclama UN mensaje (con identidad de reclamo). Se llama con el turno de envío YA tomado: esperar capacidad nunca consume el
// lease de un mensaje (antes se reclamaban hasta N mensajes y los que esperaban turno podían perder su reclamo y duplicarse).
// FOR UPDATE SKIP LOCKED: un mensaje cuyo envío está en curso (su transacción lo tiene bloqueado) NO se puede reclamar, ni
// siquiera con el lease vencido.
async function claimOne(): Promise<Claimed | undefined> {
  const rows = await db.q<Claimed>(
    `update outbound_mail set state = 'sending', lease_until = $1, claim_token = gen_random_uuid(), attempts = attempts + 1, updated_at = now()
      where id = (select id from outbound_mail
                   where ((state = 'pending' and next_attempt_at <= vb_now()) or (state = 'sending' and lease_until < vb_now())) and attempts < $2 and expires_at > vb_now()
                   order by next_attempt_at, id limit 1 for update skip locked)
      returning id, to_email, user_id, subject, body, attempts, claim_token`,
    [new Date(now().getTime() + 5 * 60_000), OPS.mailMaxAttempts],
  );
  return rows[0];
}

export async function processMailQueue(o: { limit?: number } = {}): Promise<MailReport> {
  // Mantenimiento: sin esperar a filas bloqueadas por un envío en curso (skip locked).
  const expired = await db.q(
    `update outbound_mail set state = 'expired', body = null, updated_at = now()
      where id in (select id from outbound_mail where state in ('pending', 'sending') and expires_at <= vb_now() for update skip locked) returning id`,
  );
  // Cierre explícito de lo que ya agotó sus intentos (p. ej. el worker murió durante el último): no queda "sending" hasta
  // expirar; el cuerpo (con el enlace) se borra y el fallo queda visible en las métricas.
  const exhausted = await db.q(
    `update outbound_mail set state = 'failed', body = null, last_error = 'attempts_exhausted', lease_until = null, updated_at = now()
      where id in (select id from outbound_mail where attempts >= $1 and ((state = 'sending' and lease_until < vb_now()) or state = 'pending') for update skip locked) returning id`,
    [OPS.mailMaxAttempts],
  );
  if (exhausted.length) await logEventBounded({ kind: "mail_failed_permanent", detail: { reason: "attempts_exhausted", count: exhausted.length } });
  const r: MailReport = { claimed: 0, sent: 0, stored: 0, retried: 0, permanentlyFailed: exhausted.length, expired: expired.length };
  let failedPermanently = 0;
  const events: MailEvent[] = []; // se registran al terminar cada transacción, nunca dentro de ella
  for (let i = 0; i < (o.limit ?? OPS.mailBatch); i++) {
    // 1.º el turno de envío (sin conexión ni reclamo retenidos), 2.º el reclamo, 3.º comprobar+enviar+resultado.
    const out = await withSendSlot(async (): Promise<Outcome | "none"> => {
      const m = await claimOne();
      if (!m) return "none";
      r.claimed++;
      return processClaimed(m, events);
    });
    for (const e of events.splice(0)) await logEventBounded(e); // con la transacción ya cerrada y su conexión liberada
    if (out === "none") break;
    if (out === "skipped" || out === "released") r.claimed--;
    else if (out === "cancelled") { r.claimed--; r.expired++; }
    else if (out === "sent") r.sent++;
    else if (out === "stored") r.stored++;
    else if (out === "retried" || out === "errored") r.retried++;
    else if (out === "failed") { r.permanentlyFailed++; failedPermanently++; }
  }
  if (failedPermanently) await logEventBounded({ kind: "mail_failed_permanent", detail: { count: failedPermanently } });
  return r;
}

// Gancho de PRUEBA: procesa un reclamo concreto (p. ej. uno obsoleto) sin pasar por el reclamo ni por el turno de envío.
export const processClaimedForTests = (m: Claimed, events: MailEvent[] = []) => processClaimed(m, events);

// Comprueba, envía y registra el resultado BAJO el bloqueo COMPARTIDO del usuario (el mismo que toma el encolado y que
// deleteAccount toma EXCLUSIVO): si la eliminación confirma primero, aquí se ve y NO se envía; si esta comprobación gana, la
// eliminación espera a que termine la llamada al proveedor (un mensaje ya entregado no se puede retirar). Además se bloquea
// la FILA del mensaje y se exige SU identidad de reclamo: nadie más puede reclamarlo ni escribir su resultado mientras dura el
// envío, y si el reclamo ya fue sustituido este worker no envía ni actualiza nada. Mantiene una conexión mientras dura el envío
// (tiempo máximo del proveedor); no existe entrega "exactamente una vez" si el proveedor pierde la respuesta tras aceptar.
async function processClaimed(m: Claimed, events: MailEvent[]): Promise<Outcome> {
  const mine = "id = $1 and state = 'sending' and claim_token = $2";
  try {
    return await tx(async (t): Promise<Outcome> => {
      if (!m.user_id) {
        await t.q(`update outbound_mail set state = 'expired', body = null, last_error = 'no_user', lease_until = null, updated_at = now() where ${mine}`, [m.id, m.claim_token]);
        return "cancelled";
      }
      await t.q("select pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [`mailuser:${m.user_id}`]);
      const cur = await t.one<{ state: string; mine: boolean; has_user: boolean; deleted: boolean; age_s: number }>(
        `select m.state, (m.claim_token = $2) mine, (u.id is not null) has_user, exists (select 1 from deleted_user_ids d where d.user_id = m.user_id) deleted,
                extract(epoch from (now() - m.created_at))::float8 age_s
           from outbound_mail m left join "user" u on u.id = m.user_id where m.id = $1 for update of m`, [m.id, m.claim_token]);
      if (!cur || cur.state !== "sending" || !cur.mine) return "skipped"; // cancelado, expirado o reclamo SUSTITUIDO: no es nuestro
      if (!cur.has_user) {
        // Usuario eliminado (marca) → se cancela y se borra el cuerpo. Usuario AÚN NO VISIBLE (la verificación se encola antes de
        // que Better Auth confirme el alta): dentro del período de gracia se devuelve a la cola SIN gastar el intento; pasada la
        // gracia sin usuario (el alta falló) se cancela.
        if (cur.deleted || cur.age_s > MAIL_USER_GRACE_SECONDS) {
          await t.q(`update outbound_mail set state = 'expired', body = null, last_error = $3, lease_until = null, updated_at = now() where ${mine}`, [m.id, m.claim_token, cur.deleted ? "account_deleted" : "user_missing"]);
          return "cancelled";
        }
        await t.q(`update outbound_mail set state = 'pending', attempts = greatest(attempts - 1, 0), lease_until = null, next_attempt_at = $3, updated_at = now() where ${mine}`,
          [m.id, m.claim_token, new Date(now().getTime() + 30_000)]);
        return "released";
      }
      const { result: res, event } = await sendMailRaw({ to: m.to_email, subject: m.subject, text: m.body });
      if (event) events.push(event);
      if (res.status === "sent") {
        await t.q(`update outbound_mail set state = 'sent', accepted_at = $3, body = null, last_error = null, lease_until = null, updated_at = now() where ${mine}`, [m.id, m.claim_token, now()]);
        return "sent";
      }
      if (res.status === "stored") {
        await t.q(`update outbound_mail set state = 'stored', body = null, last_error = 'stored_locally', lease_until = null, updated_at = now() where ${mine}`, [m.id, m.claim_token]);
        return "stored";
      }
      if (res.reason === "recipient_not_allowed") { // permanente: no se reintenta y se borra el cuerpo (con su enlace)
        await t.q(`update outbound_mail set state = 'failed', body = null, last_error = 'recipient_not_allowed', lease_until = null, updated_at = now() where ${mine}`, [m.id, m.claim_token]);
        return "failed";
      }
      if (m.attempts >= OPS.mailMaxAttempts) {
        await t.q(`update outbound_mail set state = 'failed', body = null, last_error = $3, lease_until = null, updated_at = now() where ${mine}`, [m.id, m.claim_token, (res.reason ?? "unknown").slice(0, 60)]);
        return "failed";
      }
      const waitMin = 2 ** (m.attempts - 1); // 1, 2, 4, 8 min
      await t.q(
        `update outbound_mail set state = 'pending', last_error = $3, lease_until = null, next_attempt_at = $4, updated_at = now() where ${mine}`,
        [m.id, m.claim_token, (res.reason ?? "unknown").slice(0, 60), new Date(now().getTime() + waitMin * 60_000)],
      );
      return "retried";
    });
  } catch (err) {
    // La transacción se revirtió (p. ej. caída de la base): el mensaje seguía "sending" con su lease. Se intenta devolverlo a la
    // cola con espera (solo si el reclamo sigue siendo nuestro); si tampoco se puede, el lease vencido lo recupera.
    events.push({ kind: "mail_worker_error", detail: { error: String((err as { code?: string }).code ?? (err as Error)?.name ?? "error").slice(0, 40) } });
    await db.q(
      "update outbound_mail set state = 'pending', last_error = 'worker_error', lease_until = null, next_attempt_at = $3, updated_at = now() where id = $1 and state = 'sending' and claim_token = $2",
      [m.id, m.claim_token, new Date(now().getTime() + 60_000)],
    ).catch(() => {});
    return "errored";
  }
}

export async function mailQueueStats() {
  return (await db.one<{ pending: number; failed: number; oldest_minutes: number | null }>(
    `select count(*) filter (where state in ('pending','sending'))::int pending, count(*) filter (where state = 'failed')::int failed,
            (extract(epoch from (vb_now() - min(created_at) filter (where state in ('pending','sending'))) ) / 60)::int oldest_minutes
       from outbound_mail`,
  ))!;
}
