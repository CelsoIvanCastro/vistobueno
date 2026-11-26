import http from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { closePool, db, pool } from "@/server/db";
import { processMailQueue, setMailSendConcurrencyForTests, setMailTransportForTests } from "@/server/mail";
import { admin, sql, useEnv as setEnv } from "./helpers"; // (alias: la regla de hooks de React confunde «use…» con un hook)

// H01 · Una caída del proveedor de correo no debe agotar el pool: PostgreSQL real, pool representativo (max 10), diez workers
// concurrentes y un proveedor HTTP local controlado (sin red externa ni correos reales).
afterAll(closePool);

let restoreEnv: (() => Promise<void>) | undefined;
let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await Promise.resolve(f()).catch(() => {});
  setMailSendConcurrencyForTests(null);
  vi.restoreAllMocks();
  await restoreEnv?.();
  restoreEnv = undefined;
  await sql("delete from outbound_mail"); // no dejar filas pendientes que otras pruebas (con reloj adelantado) encontrarían vencidas
});

const withTimeout = <T,>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`TIEMPO AGOTADO (${ms} ms): ${what}`)), ms))]);

// Proveedor local: responde `status` cuando llegaron `hold` peticiones (0 = al instante) o al llamar release(); 'hang' no responde.
async function provider(o: { status: number | "hang"; hold?: number }) {
  const s = { received: 0, inflight: 0, maxInflight: 0, held: [] as http.ServerResponse[] };
  const answer = (res: http.ServerResponse) => {
    s.inflight--;
    if (o.status === "hang") return;
    res.writeHead(o.status, { "content-type": "application/json" });
    res.end("{}");
  };
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      s.received++; s.inflight++; s.maxInflight = Math.max(s.maxInflight, s.inflight);
      s.held.push(res);
      if (o.hold === undefined || s.held.length >= o.hold) release();
    });
  });
  const release = () => { for (const r of s.held.splice(0)) answer(r); };
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/emails`;
  return { ...s, state: s, release, url };
}

async function arrange(url: string, n = 10) {
  setMailTransportForTests(null); // transporte REAL (fetch) contra el proveedor local
  restoreEnv = await setEnv({ RESEND_API_KEY: "fake-local-test", MAIL_FROM: "probe@ejemplo.test", MAIL_API_URL: url });
  await sql("delete from outbound_mail");
  for (let i = 0; i < n; i++) {
    const id = randomUUID();
    const email = `pool-${i}-${id.slice(0, 6)}@ejemplo.test`;
    await sql(`insert into "user"(id, name, email, "emailVerified") values ($1,'p',$2,true)`, [id, email]);
    await sql(
      `insert into outbound_mail(kind, to_email, user_id, subject, body, state, expires_at, next_attempt_at)
       values ('password_reset', $1, $2, 'Asunto', 'cuerpo con enlace secreto', 'pending', now() + interval '1 hour', now() - interval '1 second')`,
      [email, id],
    );
  }
  await db.q("select 1"); // la base ya está declarada y el pool, creado
}
const ten = () => Array.from({ length: 10 }, () => processMailQueue({ limit: 1 }));
const poolState = () => ({ total: pool().totalCount, idle: pool().idleCount, waiting: pool().waitingCount });
const probeRead = async () => { const t0 = Date.now(); const r = await withTimeout(db.one<{ probe: number }>("select 42 probe"), 2_000, "lectura independiente"); return { ms: Date.now() - t0, v: r?.probe }; };
const rows = () => sql("select state, attempts, last_error, body is not null has_body, next_attempt_at > now() future from outbound_mail order by to_email");

describe("H01 · el worker de correo no agota el pool (diez workers, PostgreSQL real, proveedor local)", () => {
  it("control: proveedor 200 con los diez envíos SIMULTÁNEOS → terminan todos, se liberan las conexiones y una lectura ajena responde", async () => {
    const p = await provider({ status: 200, hold: 10 }); // responde cuando llegaron las 10: obliga a retener 10 conexiones a la vez
    await arrange(p.url);
    setMailSendConcurrencyForTests(10); // presión máxima sobre el pool
    const reports = await withTimeout(Promise.all(ten()), 10_000, "diez workers con proveedor 200");
    expect(reports.reduce((a, r) => a + r.sent, 0)).toBe(10);
    expect(p.state.maxInflight).toBe(10);
    expect(poolState()).toMatchObject({ waiting: 0 });
    expect(poolState().idle).toBe(poolState().total); // todas las conexiones libres
    expect((await probeRead()).v).toBe(42);
    expect((await rows()).every((r) => r.state === "sent" && !r.has_body)).toBe(true);
  });

  it("proveedor 503 con los diez envíos simultáneos (el escenario del interbloqueo): terminan todos de forma acotada, liberan el pool y dejan reintentos coherentes; el diagnóstico se conserva", async () => {
    const p = await provider({ status: 503, hold: 10 });
    await arrange(p.url);
    setMailSendConcurrencyForTests(10); // los diez retienen una conexión cada uno: cualquier segunda adquisición anidada bloquearía a todos
    await sql("delete from security_events where kind = 'mail_failed'");
    const reports = await withTimeout(Promise.all(ten()), 10_000, "diez workers con proveedor 503 (antes: ninguno terminaba)");
    expect(reports.reduce((a, r) => a + r.retried, 0)).toBe(10);
    expect(p.state.maxInflight).toBe(10);
    expect(poolState()).toMatchObject({ waiting: 0 });
    expect(poolState().idle).toBe(poolState().total);
    expect((await probeRead()).ms).toBeLessThan(1_000); // la lectura ajena responde
    const q = await rows();
    expect(q).toHaveLength(10);
    expect(q.every((r) => r.state === "pending" && r.attempts === 1 && r.last_error === "http_503" && r.future && r.has_body)).toBe(true); // reintento programado, sin gastar de más
    // diagnóstico útil, sin tokens ni cuerpos
    const ev = await sql("select detail from security_events where kind = 'mail_failed'");
    expect(ev).toHaveLength(10);
    expect(ev.every((e) => (e.detail as { http: number }).http === 503)).toBe(true);
    expect(JSON.stringify(ev)).not.toMatch(/secreto|enlace|@ejemplo/);
  });

  it("proveedor LENTO con el límite por defecto: nunca se retienen más de OPS.mailMaxConcurrentSends conexiones y las lecturas ajenas responden mientras tanto", async () => {
    const p = await provider({ status: 200, hold: Infinity }); // no responde hasta release()
    await arrange(p.url);
    const jobs = ten().map((j) => withTimeout(j, 20_000, "worker con proveedor lento"));
    for (let i = 0; i < 200 && p.state.received < 3; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200)); // margen: si hubiera más de 3, ya habrían llegado
    expect(p.state.received).toBe(3); // solo 3 envíos en curso; los otros 7 esperan turno SIN conexión
    const busy = poolState().total - poolState().idle;
    expect(busy).toBeLessThanOrEqual(3);
    expect((await probeRead()).ms).toBeLessThan(1_000); // el pool no está acaparado: login, páginas y lecturas siguen
    p.release();
    for (let i = 0; i < 400 && p.state.received < 10; i++) { await new Promise((r) => setTimeout(r, 25)); p.release(); }
    const reports = await Promise.all(jobs);
    expect(reports.reduce((a, r) => a + r.sent, 0)).toBe(10);
    expect(p.state.maxInflight).toBeLessThanOrEqual(3);
  });

  it("timeout del transporte: el proveedor no responde → los diez terminan al vencer el tiempo máximo (reason 'timeout'), liberan el pool y reprograman", async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(300)); // 300 ms en vez de 10 s para que la prueba sea acotada
    const p = await provider({ status: "hang" });
    await arrange(p.url);
    setMailSendConcurrencyForTests(10);
    const reports = await withTimeout(Promise.all(ten()), 8_000, "diez workers con proveedor colgado");
    expect(reports.reduce((a, r) => a + r.retried, 0)).toBe(10);
    expect(poolState()).toMatchObject({ waiting: 0 });
    expect(poolState().idle).toBe(poolState().total);
    expect((await probeRead()).v).toBe(42);
    expect((await rows()).every((r) => r.state === "pending" && r.last_error === "timeout" && r.future)).toBe(true);
  });

  it("si el REGISTRO del error falla, el trabajo se cierra igual (estado confirmado antes de registrar) y no se retiene ninguna conexión", async () => {
    const p = await provider({ status: 503 });
    await arrange(p.url, 4);
    setMailSendConcurrencyForTests(4);
    await sql("alter table security_events add constraint zz_h01_insert_falla check (false) not valid"); // todo INSERT de eventos falla
    cleanups.push(() => sql("alter table security_events drop constraint if exists zz_h01_insert_falla").then(() => undefined));
    const reports = await withTimeout(Promise.all(Array.from({ length: 4 }, () => processMailQueue({ limit: 1 }))), 8_000, "workers con el registro de eventos fallando");
    expect(reports.reduce((a, r) => a + r.retried, 0)).toBe(4);
    expect((await rows()).every((r) => r.state === "pending" && r.last_error === "http_503")).toBe(true);
    expect(poolState()).toMatchObject({ waiting: 0 });
  });

  it("si el registro queda BLOQUEADO en la base, el worker no espera indefinidamente: cierra el trabajo y sigue (espera acotada)", async () => {
    const p = await provider({ status: 503 });
    await arrange(p.url, 1);
    const holder = admin();
    await holder.connect();
    await holder.query("begin");
    await holder.query("lock table security_events in access exclusive mode"); // todo INSERT de eventos se queda esperando
    cleanups.push(async () => { await holder.query("rollback").catch(() => {}); await holder.end().catch(() => {}); });
    const t0 = Date.now();
    const rep = await withTimeout(processMailQueue({ limit: 1 }), 8_000, "worker con el registro de eventos bloqueado");
    expect(rep.retried).toBe(1);
    expect(Date.now() - t0).toBeLessThan(6_000); // acotado por OPS.mailLogWaitMs
    expect((await rows())[0]).toMatchObject({ state: "pending", last_error: "http_503" }); // el estado ya estaba confirmado
    await holder.query("rollback"); // libera el INSERT que quedó esperando
  });

  it("J03 · registro BLOQUEADO con diez workers: el SERVIDOR cancela los INSERT, las conexiones se liberan y una lectura ajena responde ANTES de retirar el bloqueo; sin contaminar el pool", async () => {
    const p = await provider({ status: 503 });
    await arrange(p.url, 10);
    setMailSendConcurrencyForTests(10);
    const holder = admin();
    await holder.connect();
    await holder.query("begin");
    await holder.query("lock table security_events in access exclusive mode"); // todo INSERT de eventos queda esperando
    cleanups.push(async () => { await holder.query("rollback").catch(() => {}); await holder.end().catch(() => {}); });
    const reports = await withTimeout(Promise.all(ten()), 12_000, "diez workers con el registro de eventos bloqueado");
    expect(reports.reduce((a, r) => a + r.retried, 0)).toBe(10);
    // EL BLOQUEO SIGUE PUESTO: antes quedaban diez INSERT bloqueados, cero conexiones libres y la lectura ajena esperando
    expect((await sql("select count(*)::int n from pg_stat_activity where usename = 'vb_app' and wait_event_type = 'Lock'"))[0].n).toBe(0);
    expect(poolState()).toMatchObject({ waiting: 0 });
    expect(poolState().idle).toBe(poolState().total);
    expect((await probeRead()).v).toBe(42);
    expect((await rows()).every((r) => r.state === "pending" && r.last_error === "http_503")).toBe(true);
    // los timeouts son LOCALES a la transacción del registro: ninguna conexión del pool queda con ellos
    const settings = await Promise.all(Array.from({ length: 10 }, () => db.one<{ st: string; lt: string }>("select current_setting('statement_timeout') st, current_setting('lock_timeout') lt")));
    expect(settings.every((x) => x?.st === "0" && x?.lt === "0")).toBe(true);
    await holder.query("rollback");
  });
});
