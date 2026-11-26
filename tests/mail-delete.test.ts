import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { deleteAccount } from "@/server/account";
import { closePool } from "@/server/db";
import { enqueueMail, processMailQueue, setMailTransportForTests, type Msg } from "@/server/mail";
import { admin, makeOwner, sql, waitBlocked } from "./helpers";

afterAll(closePool);
const holds: Array<() => Promise<void>> = [];
afterEach(async () => { setMailTransportForTests(null); vi.restoreAllMocks(); for (const f of holds.splice(0)) await f().catch(() => {}); });

// Retiene un bloqueo en una conexión independiente (la misma coordinación que usa la aplicación).
async function hold(statement: string, params: unknown[], tx = false) {
  const c = admin();
  await c.connect();
  if (tx) await c.query("begin");
  await c.query(statement, params);
  let done = false;
  holds.push(async () => { if (!done) { done = true; await c.query(tx ? "rollback" : "select pg_advisory_unlock_all()").catch(() => {}); await c.end(); } });
  return {
    query: (s: string, p: unknown[] = []) => c.query(s, p),
    release: async () => { done = true; await c.query(tx ? "commit" : "select pg_advisory_unlock_all()"); await c.end(); },
  };
}
const send = (email: string, userId: string, kind: "password_reset" | "verification" = "password_reset") =>
  enqueueMail({ kind, to: email, userId, subject: "Asunto", text: "Abre http://localhost/enlace?token=TOKEN-SECRETO-DE-PRUEBA", ttlMinutes: 60 });
const rows = (email: string) => sql("select state, body, last_error, user_id from outbound_mail where to_email = $1 order by created_at", [email]);
const lockKey = (email: string) => `mail:password_reset:${email}`;

describe("G04 · el encolado de correo y la eliminación de la cuenta comparten un bloqueo y revalidan al usuario", () => {
  it("ORDEN A — el borrado se confirma PRIMERO: el encolado en espera ya no encuentra al usuario y NO crea el mensaje", async () => {
    const o = await makeOwner("borrado-primero");
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); return { status: "sent" }; });
    // el borrado tiene el bloqueo exclusivo del usuario (aún sin confirmar): la misma clave que usa deleteAccount
    const del = await hold("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`mailuser:${o.userId}`], true);
    const pending = send(o.email, o.userId);
    await waitBlocked(1, "%pg_advisory_xact_lock_shared%"); // el encolado (que ya había leído al usuario antes) espera el bloqueo común
    await del.query("insert into deleted_user_ids(user_id) values ($1)", [o.userId]);
    await del.query('delete from "user" where id = $1', [o.userId]);
    await del.release(); // se confirma el borrado
    expect(await pending).toEqual({ queued: false, reason: "user_gone" });
    expect(await rows(o.email)).toHaveLength(0); // antes: se guardaba el mensaje DESPUÉS del borrado
    await processMailQueue();
    expect(sent.filter((m) => m.to === o.email)).toHaveLength(0);
    expect((await sql('select count(*)::int n from "user" where id = $1', [o.userId]))[0].n).toBe(0);
  });

  it("ORDEN A para la VERIFICACIÓN (su fila de usuario puede no ser visible al encolar): la marca de usuario eliminado impide encolarla después del borrado", async () => {
    const o = await makeOwner("verificacion-borrada");
    setMailTransportForTests(async () => ({ status: "sent" }));
    const del = await hold("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`mailuser:${o.userId}`], true);
    const pending = send(o.email, o.userId, "verification");
    await waitBlocked(1, "%pg_advisory_xact_lock_shared%");
    await del.query("insert into deleted_user_ids(user_id) values ($1)", [o.userId]);
    await del.query('delete from "user" where id = $1', [o.userId]);
    await del.release();
    expect(await pending).toEqual({ queued: false, reason: "user_gone" });
    expect(await rows(o.email)).toHaveLength(0);
    // y un reintento posterior de la misma identidad tampoco entra
    expect(await send(o.email, o.userId, "verification")).toEqual({ queued: false, reason: "user_gone" });
  });

  it("ORDEN B — el encolado se confirma PRIMERO (pausado dentro de su transacción): la eliminación espera, luego cancela el mensaje y borra su cuerpo", async () => {
    const o = await makeOwner("encolado-primero");
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); return { status: "sent" }; });
    const advisory = await hold("select pg_advisory_lock(hashtextextended($1, 0))", [lockKey(o.email)]); // pausa el encolado tras leer al usuario
    const enqueued = send(o.email, o.userId);
    await waitBlocked(1, "%pg_advisory_xact_lock%");
    const deletion = deleteAccount(o.userId); // la acción real de borrado
    await waitBlocked(2, "%pg_advisory_xact_lock%"); // el encolado (pausa de correo) y la eliminación (bloqueo exclusivo del usuario): no se cuela entre la lectura y el alta
    expect((await sql('select count(*)::int n from "user" where id = $1', [o.userId]))[0].n).toBe(1); // aún no se borró
    await advisory.release(); // el encolado continúa y confirma
    expect(await enqueued).toEqual({ queued: true });
    await deletion;
    const r = await rows(o.email);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ state: "expired", body: null, last_error: "account_deleted", user_id: o.userId }); // cancelado y sin enlace
    await processMailQueue();
    expect(sent.filter((m) => m.to === o.email)).toHaveLength(0);
    expect((await sql('select count(*)::int n from "user" where id = $1', [o.userId]))[0].n).toBe(0);
  });

  it("un reintento DESPUÉS de eliminar la cuenta (misma identidad) no crea nada, ni siquiera con otra cuenta registrada con el mismo correo", async () => {
    const o = await makeOwner("reintento");
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); return { status: "sent" }; });
    await deleteAccount(o.userId);
    expect(await send(o.email, o.userId)).toEqual({ queued: false, reason: "user_gone" });
    // otra persona crea una cuenta nueva con el MISMO correo (identidad distinta)
    const nuevo = randomUUID();
    await sql(`insert into "user"(id, name, email, "emailVerified") values ($1,'otra',$2,true)`, [nuevo, o.email]);
    expect(await send(o.email, o.userId)).toEqual({ queued: false, reason: "user_gone" }); // el id viejo sigue sin poder encolar
    expect(await rows(o.email)).toHaveLength(0);
    expect(await send(o.email, nuevo)).toEqual({ queued: true }); // la identidad nueva sí, con su propia cuota
    await processMailQueue();
    expect(sent.filter((m) => m.to === o.email)).toHaveLength(1);
    expect((await rows(o.email))[0].user_id).toBe(nuevo);
  });

  it("un trabajo del usuario eliminado NO se asocia a la cuenta nueva con el mismo correo: el worker lo cancela por id antes de enviar", async () => {
    const o = await makeOwner("misma-direccion");
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); return { status: "sent" }; });
    // mensaje pendiente de A que sobrevivió (p. ej. fila anterior a esta protección y ya fuera del período de gracia)
    await sql(
      `insert into outbound_mail(kind, to_email, user_id, subject, body, state, expires_at, created_at) values ('password_reset', $1, $2, 'Asunto', 'cuerpo A', 'pending', now() + interval '1 hour', now() - interval '10 minutes')`,
      [o.email, o.userId],
    );
    await sql('delete from "user" where id = $1', [o.userId]); // A desaparece SIN pasar por deleteAccount
    const nuevo = randomUUID();
    await sql(`insert into "user"(id, name, email, "emailVerified") values ($1,'B',$2,true)`, [nuevo, o.email]);
    expect(await send(o.email, nuevo)).toEqual({ queued: true });
    const rep = await processMailQueue();
    expect(sent.filter((m) => m.to === o.email).map((m) => m.text)).toEqual([expect.stringContaining("TOKEN-SECRETO")]); // solo el de B
    expect(rep.expired).toBeGreaterThanOrEqual(1);
    const r = await rows(o.email);
    expect(r.find((x) => x.user_id === o.userId)).toMatchObject({ state: "expired", body: null, last_error: "user_missing" });
    expect(r.find((x) => x.user_id === nuevo)).toMatchObject({ state: "sent", body: null });
  });

  it("la base exige la identidad del usuario en los mensajes nuevos", async () => {
    await expect(sql(
      `insert into outbound_mail(kind, to_email, subject, body, expires_at) values ('verification', 'sin-usuario@ejemplo.test', 's', 'b', now() + interval '1 hour')`,
    )).rejects.toThrow(/outbound_mail_has_user/);
  });
});

describe("G04 · el worker comprueba y envía BAJO el bloqueo compartido del usuario", () => {
  const pendingRow = (email: string, userId: string, ageMinutes = 0, kind = "password_reset") => sql(
    `insert into outbound_mail(kind, to_email, user_id, subject, body, state, expires_at, created_at)
     values ($1, $2, $3, 'Asunto', 'cuerpo con enlace', 'pending', now() + interval '1 hour', now() - make_interval(mins => $4::int)) returning id`,
    [kind, email, userId, ageMinutes],
  );

  it("la eliminación ya está EN CURSO cuando el worker comprueba: el worker espera, ve el borrado confirmado y NO envía (la ventana entre comprobar y enviar está cerrada)", async () => {
    const o = await makeOwner("worker-espera");
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); return { status: "sent" }; });
    await pendingRow(o.email, o.userId);
    const del = await hold("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`mailuser:${o.userId}`], true); // deleteAccount a medias
    const worker = processMailQueue();
    await waitBlocked(1, "%pg_advisory_xact_lock_shared%"); // el worker reclamó el mensaje y espera el bloqueo del usuario
    await del.query("insert into deleted_user_ids(user_id) values ($1)", [o.userId]);
    await del.query('delete from "user" where id = $1', [o.userId]);
    await del.release(); // el borrado confirma
    expect(await worker).toMatchObject({ sent: 0 });
    expect(sent.filter((m) => m.to === o.email)).toHaveLength(0);
    expect((await rows(o.email))[0]).toMatchObject({ state: "expired", body: null, last_error: "account_deleted" });
  });

  it("el envío ya EMPEZÓ (el worker tiene el bloqueo): la eliminación espera a que termine la llamada al proveedor; después cancela lo que quede pendiente", async () => {
    const o = await makeOwner("envio-primero");
    await pendingRow(o.email, o.userId, 0, "verification"); // este se envía
    await pendingRow(o.email, o.userId, 0, "password_reset"); // este quedará pendiente (lo cancela la eliminación)
    let release!: () => void;
    let inSend!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const started = new Promise<void>((r) => { inSend = r; });
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); inSend(); await gate; return { status: "sent" }; });
    const worker = processMailQueue({ limit: 1 }); // un solo mensaje por ejecución
    await started; // la llamada al proveedor está en curso, con el bloqueo compartido tomado
    const deletion = deleteAccount(o.userId);
    await waitBlocked(1, "%pg_advisory_xact_lock(%"); // la eliminación espera el bloqueo exclusivo
    expect((await sql('select count(*)::int n from "user" where id = $1', [o.userId]))[0].n).toBe(1); // aún no se borró
    release();
    expect(await worker).toMatchObject({ sent: 1 });
    await deletion;
    expect(sent).toHaveLength(1); // el ya entregado no se puede retirar (limitación documentada)...
    const r = await rows(o.email);
    expect(r.filter((x) => x.state === "sent")).toHaveLength(1);
    expect(r.filter((x) => x.state === "expired" && x.last_error === "account_deleted" && x.body === null)).toHaveLength(1); // ...pero el pendiente se cancela
    await processMailQueue();
    expect(sent).toHaveLength(1); // nada más sale tras la eliminación
  });

  it("verificación encolada ANTES de que el alta sea visible: dentro de la gracia el worker la devuelve a la cola sin cancelarla ni gastar el intento; sale en cuanto el usuario existe", async () => {
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); return { status: "sent" }; });
    const uid = randomUUID();
    const email = `alta-${uid.slice(0, 8)}@ejemplo.test`;
    await pendingRow(email, uid, 0, "verification"); // el usuario todavía NO existe (Better Auth aún no confirma el alta)
    expect(await processMailQueue()).toMatchObject({ sent: 0 });
    let r = (await rows(email))[0];
    expect(r).toMatchObject({ state: "pending" });
    expect(r.body).not.toBeNull(); // no se canceló ni se borró el cuerpo
    expect((await sql("select attempts from outbound_mail where to_email = $1", [email]))[0].attempts).toBe(0); // sin gastar el intento
    await sql(`insert into "user"(id, name, email, "emailVerified") values ($1,'alta',$2,false)`, [uid, email]); // el alta se confirma
    await sql("update outbound_mail set next_attempt_at = now() - interval '1 second' where to_email = $1", [email]);
    expect(await processMailQueue()).toMatchObject({ sent: 1 });
    r = (await rows(email))[0];
    expect(r).toMatchObject({ state: "sent", body: null });
    expect(sent.filter((m) => m.to === email)).toHaveLength(1);
  });

  it("un alta que nunca se confirmó (pasada la gracia) o con marca de eliminado se cancela, sin enviar", async () => {
    const sent: Msg[] = [];
    setMailTransportForTests(async (m) => { sent.push(m); return { status: "sent" }; });
    const stale = randomUUID();
    const gone = randomUUID();
    const e1 = `rollback-${stale.slice(0, 8)}@ejemplo.test`;
    const e2 = `marca-${gone.slice(0, 8)}@ejemplo.test`;
    await pendingRow(e1, stale, 10, "verification"); // 10 min sin usuario ni marca: el alta falló
    await pendingRow(e2, gone, 0, "verification"); // joven, pero con marca de eliminado: se cancela ya
    await sql("insert into deleted_user_ids(user_id) values ($1)", [gone]);
    await processMailQueue();
    expect((await rows(e1))[0]).toMatchObject({ state: "expired", body: null, last_error: "user_missing" });
    expect((await rows(e2))[0]).toMatchObject({ state: "expired", body: null, last_error: "account_deleted" });
    expect(sent.filter((m) => m.to === e1 || m.to === e2)).toHaveLength(0);
  });
});

