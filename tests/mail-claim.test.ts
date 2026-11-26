import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { setClock } from "@/server/clock";
import { closePool } from "@/server/db";
import { processClaimedForTests, processMailQueue, setMailSendConcurrencyForTests, setMailTransportForTests, type Msg } from "@/server/mail";
import { admin, resetClock, sql, waitBlocked } from "./helpers";

// J01 · Un mensaje cuyo reclamo fue sustituido no puede enviarse dos veces. PostgreSQL real, concurrencia por defecto (3 turnos)
// y transporte inyectado con barreras (sin dormir). El reloj controlado simula la espera prolongada de la revisión.
afterAll(closePool);
const MIN = 60_000;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await Promise.resolve(f()).catch(() => {});
  setMailTransportForTests(null);
  setMailSendConcurrencyForTests(null);
  resetClock();
  await sql("delete from outbound_mail");
});

const withTimeout = <T,>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`TIEMPO AGOTADO (${ms} ms): ${what}`)), ms))]);
function barrier() {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  return { wait: () => gate, open };
}
async function seed(n: number) {
  await sql("delete from outbound_mail");
  const out: Array<{ id: string; email: string; userId: string }> = [];
  for (let i = 0; i < n; i++) {
    const userId = randomUUID();
    const email = `claim-${i}-${userId.slice(0, 6)}@ejemplo.test`;
    await sql(`insert into "user"(id, name, email, "emailVerified") values ($1,'c',$2,true)`, [userId, email]);
    const r = await sql(
      `insert into outbound_mail(kind, to_email, user_id, subject, body, state, expires_at, next_attempt_at, created_at)
       values ('password_reset', $1, $2, 'Asunto', 'cuerpo con enlace', 'pending', now() + interval '2 hours', now() - interval '1 second', now() - interval '1 minute') returning id`,
      [email, userId],
    );
    out.push({ id: r[0].id as string, email, userId });
  }
  return out;
}
const spin = async (cond: () => boolean | Promise<boolean>, what: string, ms = 8_000) => {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error(`no se observó: ${what}`); await new Promise((r) => setTimeout(r, 15)); }
};
const row = async (id: string) => (await sql("select state, attempts, claim_token, lease_until, last_error from outbound_mail where id = $1", [id]))[0];

describe("J01 · reclamo sustituido: el worker anterior no envía ni actualiza el resultado del nuevo dueño", () => {
  it("escenario de la revisión: 3 turnos ocupados, el 4.º mensaje ESPERA, el reloj avanza 6 min y otro worker entra → cada mensaje sale UNA vez", async () => {
    const msgs = await seed(4);
    const sends: Record<string, number> = {};
    const gate = barrier();
    let inSend = 0;
    setMailTransportForTests(async (m: Msg) => { sends[m.to] = (sends[m.to] ?? 0) + 1; inSend++; await gate.wait(); return { status: "sent" }; });
    const first3 = [1, 2, 3].map(() => processMailQueue({ limit: 1 }));
    await spin(() => inSend === 3, "tres envíos ocupando los tres turnos");
    const fourth = processMailQueue({ limit: 1 }); // espera turno
    await new Promise((r) => setTimeout(r, 150));
    // esperar capacidad NO consume el reclamo del mensaje: sigue sin reclamar y sin intentos gastados
    const waiting = await sql("select state, attempts, claim_token from outbound_mail where state = 'pending'");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ attempts: 0, claim_token: null });
    setClock(new Date(Date.now() + 6 * MIN)); // vencen los 5 min de reclamo de lo que está en vuelo
    const fifth = processMailQueue({ limit: 1 });
    await new Promise((r) => setTimeout(r, 150));
    gate.open(); // se liberan los turnos
    await withTimeout(Promise.all([...first3, fourth, fifth]), 15_000, "todos los workers");
    // antes: el 4.º mensaje se enviaba dos veces (attempts=2); ahora cada uno exactamente una
    expect(Object.keys(sends).sort()).toEqual(msgs.map((m) => m.email).sort());
    expect(Object.values(sends).every((n) => n === 1)).toBe(true);
    for (const m of msgs) expect(await row(m.id)).toMatchObject({ state: "sent", attempts: 1 });
  });

  it("un mensaje con el envío EN CURSO no puede reclamarse aunque su reclamo haya vencido: nadie lo envía por segunda vez", async () => {
    const [m] = await seed(1);
    const gate = barrier();
    const calls: string[] = [];
    let started = false;
    setMailTransportForTests(async (x: Msg) => { calls.push(x.to); started = true; await gate.wait(); return { status: "sent" }; });
    const a = processMailQueue({ limit: 1 });
    await spin(() => started, "el envío del primer worker en curso");
    setClock(new Date(Date.now() + 6 * MIN)); // el reclamo (5 min) ya venció...
    const b = await withTimeout(processMailQueue({ limit: 1 }), 5_000, "segundo worker (no debe quedarse esperando ni reclamar)");
    expect(b).toMatchObject({ claimed: 0, sent: 0 }); // ...pero la fila está bloqueada por el envío en curso: no se reclama
    gate.open();
    await a;
    expect(calls).toHaveLength(1);
    expect(await row(m.id)).toMatchObject({ state: "sent", attempts: 1 });
  });

  it("identidad del reclamo: el worker CUYO reclamo fue sustituido (mientras esperaba el bloqueo del usuario) no envía; solo envía el nuevo dueño", async () => {
    const [m] = await seed(1);
    const calls: string[] = [];
    setMailTransportForTests(async (x: Msg) => { calls.push(x.to); return { status: "sent" }; });
    // el usuario tiene el bloqueo EXCLUSIVO tomado (p. ej. una eliminación de cuenta en curso): los workers reclaman y esperan
    const keeper = admin();
    await keeper.connect();
    await keeper.query("begin");
    await keeper.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`mailuser:${m.userId}`]);
    cleanups.push(async () => { await keeper.query("rollback").catch(() => {}); await keeper.end().catch(() => {}); });
    const a = processMailQueue({ limit: 1 });
    await waitBlocked(1, "%pg_advisory_xact_lock_shared%"); // A reclamó (token A) y espera el bloqueo del usuario
    setClock(new Date(Date.now() + 6 * MIN)); // vence el reclamo de A: la fila NO está bloqueada todavía (A aún no la toma)
    const b = processMailQueue({ limit: 1 }); // B la reclama (token B, attempts=2)
    await waitBlocked(2, "%pg_advisory_xact_lock_shared%");
    await keeper.query("rollback"); // la eliminación NO se confirmó: ambos continúan
    const [ra, rb] = await withTimeout(Promise.all([a, b]), 10_000, "los dos workers");
    expect(calls).toHaveLength(1); // antes: dos envíos
    expect(ra.sent + rb.sent).toBe(1);
    expect(await row(m.id)).toMatchObject({ state: "sent", attempts: 2 });
  });

  it("un reclamo OBSOLETO (token distinto) no envía ni toca el resultado del nuevo dueño; el reclamo vigente sí envía", async () => {
    const [m] = await seed(1);
    const calls: string[] = [];
    setMailTransportForTests(async (x: Msg) => { calls.push(x.to); return { status: "sent" }; });
    const owner = randomUUID(); // el nuevo dueño del reclamo
    await sql("update outbound_mail set state = 'sending', attempts = 2, claim_token = $2, lease_until = now() + interval '5 minutes' where id = $1", [m.id, owner]);
    const stale = { id: m.id, to_email: m.email, user_id: m.userId, subject: "Asunto", body: "cuerpo con enlace", attempts: 1, claim_token: randomUUID() };
    expect(await processClaimedForTests(stale)).toBe("skipped"); // no es nuestro: ni envía ni actualiza
    expect(calls).toHaveLength(0);
    expect(await row(m.id)).toMatchObject({ state: "sending", attempts: 2, claim_token: owner }); // intacto
    expect(await processClaimedForTests({ ...stale, attempts: 2, claim_token: owner })).toBe("sent"); // el dueño vigente sí
    expect(calls).toHaveLength(1);
    expect(await row(m.id)).toMatchObject({ state: "sent" });
  });

  it("reclamo ABANDONADO (el worker murió): otro worker lo recupera tras vencer el lease y lo envía una sola vez", async () => {
    const [m] = await seed(1);
    await sql("update outbound_mail set state = 'sending', attempts = 1, lease_until = now() - interval '1 minute', claim_token = gen_random_uuid() where id = $1", [m.id]);
    const calls: string[] = [];
    setMailTransportForTests(async (x: Msg) => { calls.push(x.to); return { status: "sent" }; });
    expect(await processMailQueue({ limit: 5 })).toMatchObject({ sent: 1 });
    expect(await processMailQueue({ limit: 5 })).toMatchObject({ sent: 0 });
    expect(calls).toHaveLength(1);
    expect(await row(m.id)).toMatchObject({ state: "sent", attempts: 2 });
  });

  it("esperar capacidad con varios mensajes: ninguno pierde su reclamo y todos salen una vez (límite por defecto de 3 envíos simultáneos)", async () => {
    const msgs = await seed(8);
    const sends: Record<string, number> = {};
    let inflight = 0, max = 0;
    setMailTransportForTests(async (m: Msg) => { sends[m.to] = (sends[m.to] ?? 0) + 1; inflight++; max = Math.max(max, inflight); await new Promise((r) => setTimeout(r, 40)); inflight--; return { status: "sent" }; });
    await withTimeout(Promise.all(Array.from({ length: 6 }, () => processMailQueue({ limit: 4 }))), 20_000, "seis workers sobre ocho mensajes");
    expect(Object.values(sends)).toHaveLength(8);
    expect(Object.values(sends).every((n) => n === 1)).toBe(true);
    expect(max).toBeLessThanOrEqual(3);
    for (const m of msgs) expect(await row(m.id)).toMatchObject({ state: "sent", attempts: 1 });
  });
});
