import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLAN, addDays } from "@/lib/limits";
import { createOrder, handlePaymentNotification } from "@/server/billing";
import { setClock } from "@/server/clock";
import { closePool } from "@/server/db";
import { resetEnvForTests } from "@/server/env";
import { JOBS } from "@/server/jobs";
import { setMailTransportForTests, type MailResult } from "@/server/mail";
import { createPiece } from "@/server/pieces";
import { createProject } from "@/server/projects";
import { purgeWorkspace, runNotices } from "@/server/retention";
import { admin, file, makeOwner, png, resetClock, sql, waitBlocked } from "./helpers";

afterAll(closePool);
beforeEach(() => { process.env.PURGE_ENABLED = "true"; resetEnvForTests(); });
afterEach(() => { resetClock(); setMailTransportForTests(null); delete process.env.PURGE_ENABLED; resetEnvForTests(); });

const T0 = new Date("2026-04-01T10:00:00Z");
const ok: () => Promise<MailResult> = async () => ({ status: "sent" });

async function fixture() {
  setClock(T0);
  const o = await makeOwner("retencion");
  const project = await createProject(o.ws, "Contenido que debe sobrevivir");
  await createPiece(o.ws, project, { title: "P", body: "t", alt: "", file: file(await png(), "a.png", "image/png") });
  return { ...o, project };
}
const count = async (wsId: string) => (await sql("select (select count(*)::int from projects where workspace_id = $1) p, (select count(*)::int from storage_objects where workspace_id = $1) f", [wsId]))[0];
const cycles = (wsId: string) => sql("select state, notice_sent_at, notice_evidence, access_end from retention_cycles where workspace_id = $1 order by access_end", [wsId]);
async function pay(ws: { id: string }, userId: string, key: string) {
  const { orderId } = await createOrder(ws as never, userId);
  const id = String((await sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,'approved',$2,'MXN','1000001') returning id", [orderId, PLAN.priceCents]))[0].id);
  await handlePaymentNotification(id, key);
  return { orderId, paymentId: id };
}

describe("R2 · ciclo de retención: un aviso solo vale para el vencimiento al que se envió", () => {
  it("aviso antiguo → renovación → nueva expiración: NO permite borrar; con aviso nuevo aceptado y gracia cumplida, sí", async () => {
    setMailTransportForTests(ok);
    const x = await fixture();
    // 1) la prueba vence (día 7); el día 31 se avisa de ESE vencimiento
    setClock(addDays(T0, 31));
    expect(await runNotices()).toMatchObject({ registered: 1, sent: 1 });
    const first = (await cycles(x.ws.id))[0];
    expect(first).toMatchObject({ state: "sent", notice_evidence: "provider_accepted" });
    // el espacio además conserva el aviso "heredado" de la columna antigua: tampoco autoriza nada
    await sql("update workspaces set retention_notice_at = $2 where id = $1", [x.ws.id, addDays(T0, 30)]);
    // 2) renueva el mismo día 31: el ciclo anterior queda obsoleto en la misma transacción que concede el periodo
    await pay(x.ws, x.userId, "renovacion");
    expect((await cycles(x.ws.id)).map((c) => c.state)).toEqual(["obsolete"]);
    // 3) el periodo renovado (31+30 = día 61) vence y pasa su gracia (día 91): SIN aviso del ciclo actual no se borra
    setClock(addDays(T0, 93));
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "no_notice_cycle" });
    expect(await count(x.ws.id)).toEqual({ p: 1, f: 1 });
    const job = (await JOBS.purge()) as { purged: number; skipped: Record<string, number> };
    expect(job.purged).toBe(0);
    expect(job.skipped.no_notice_cycle).toBeGreaterThanOrEqual(1);
    // 4) se envía el aviso del ciclo vigente: aún no se puede borrar hasta que pasen los días de aviso
    expect(await runNotices()).toMatchObject({ sent: 1 });
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "notice_too_recent" });
    setClock(addDays(T0, 101));
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: true });
    expect(await count(x.ws.id)).toEqual({ p: 0, f: 0 });
    expect((await cycles(x.ws.id)).map((c) => c.state)).toEqual(["obsolete", "purged"]);
  });

  it("F08 · renovar y DEVOLVER el pago: el vencimiento original vuelve a ser el vigente y su ciclo obsoleto se reinicia con un aviso nuevo y un plazo nuevo", async () => {
    setMailTransportForTests(ok);
    const x = await fixture();
    setClock(addDays(T0, 31));
    expect(await runNotices()).toMatchObject({ registered: 1, sent: 1 }); // aviso del vencimiento A (día 31)
    const first = (await cycles(x.ws.id))[0];
    expect(first.state).toBe("sent");
    setClock(addDays(T0, 32));
    const p = await pay(x.ws, x.userId, "renovacion"); // día 32: renueva → el ciclo A queda obsoleto
    expect((await cycles(x.ws.id)).map((c) => c.state)).toEqual(["obsolete"]);
    setClock(addDays(T0, 33));
    await sql("update dev_provider_payments set status = 'refunded', date_last_updated = now() + interval '1 hour' where id = $1", [p.paymentId]); // posterior al aprobado (fecha real del helper)
    await handlePaymentNotification(p.paymentId, "devolucion"); // día 33: se devuelve → el acceso vuelve a vencer en A
    // el aviso viejo (día 31) NO autoriza nada: no hay purga ni siquiera con la gracia cumplida
    setClock(addDays(T0, 40));
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "notice_not_sent" });
    // día 50: el job registra de nuevo el MISMO vencimiento (antes: registered 0, sent 0 y el ciclo seguía obsoleto)
    setClock(addDays(T0, 50));
    expect(await runNotices()).toMatchObject({ registered: 1, sent: 1 });
    const again = (await cycles(x.ws.id))[0];
    expect(again.state).toBe("sent");
    expect(new Date(again.access_end).getTime()).toBe(new Date(first.access_end).getTime()); // es el mismo vencimiento
    expect(new Date(again.notice_sent_at).getTime()).toBe(addDays(T0, 50).getTime()); // con evidencia NUEVA, no la del día 31
    // plazo nuevo: no se borra hasta pasados los días de aviso contados desde el aviso nuevo
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "notice_too_recent" });
    setClock(addDays(T0, 58));
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: true });
    expect(await count(x.ws.id)).toEqual({ p: 0, f: 0 });
  });

  it("aviso fallido, no aceptado por el proveedor o ausente: los datos se conservan y queda el motivo", async () => {
    const x = await fixture();
    setClock(addDays(T0, 60));
    // sin aviso alguno
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "no_notice_cycle" });
    // proveedor de correo caído (503)
    setMailTransportForTests(async () => ({ status: "failed", reason: "http_503" }));
    expect(await runNotices()).toMatchObject({ failed: 1, sent: 0 });
    expect((await cycles(x.ws.id))[0]).toMatchObject({ state: "failed", notice_sent_at: null });
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "notice_failed" });
    // "stored" (bandeja local de desarrollo) NO es evidencia de envío
    setMailTransportForTests(async () => ({ status: "stored" }));
    setClock(addDays(T0, 61)); // vence la espera de reintento
    expect(await runNotices()).toMatchObject({ failed: 1, sent: 0 });
    expect((await sql("select last_error from retention_cycles where workspace_id = $1", [x.ws.id]))[0].last_error).toBe("stored");
    expect(await count(x.ws.id)).toEqual({ p: 1, f: 1 });
    expect((await sql("select count(*)::int n from security_events where kind = 'retention_notice_run'"))[0].n).toBeGreaterThanOrEqual(1);
    // agotados los intentos queda visible como fallo permanente (no se reintenta sin fin)
    await sql("update retention_cycles set attempts = 8, state = 'failed' where workspace_id = $1", [x.ws.id]);
    expect(await runNotices()).toMatchObject({ permanentlyFailed: 1, pendingRetry: 0 });
  });

  it("un pago repetido no reinicia ni invalida el ciclo vigente", async () => {
    setMailTransportForTests(ok);
    const x = await fixture();
    setClock(addDays(T0, 31));
    const { paymentId } = await pay(x.ws, x.userId, "p1");
    setClock(addDays(T0, 85)); // el periodo (días 31–61) venció y ya toca avisar de ESE vencimiento (61 + 23 días de espera)
    await runNotices();
    expect((await cycles(x.ws.id)).map((c) => c.state)).toEqual(["sent"]);
    await handlePaymentNotification(paymentId, "reintento-1"); // el proveedor reenvía el mismo webhook
    await handlePaymentNotification(paymentId, "reintento-2");
    expect((await cycles(x.ws.id)).map((c) => c.state)).toEqual(["sent"]); // intacto
    expect((await sql("select count(*)::int n from access_periods where kind = 'paid' and workspace_id = $1", [x.ws.id]))[0].n).toBe(1);
  });

  it("aviso EN VUELO mientras se renueva: no marca como avisado el ciclo nuevo", async () => {
    const x = await fixture();
    setClock(addDays(T0, 31));
    let entered!: () => void;
    let release!: () => void;
    const inFlight = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    setMailTransportForTests(async () => { entered(); await gate; return { status: "sent" }; }); // llamada lenta al proveedor
    const run = runNotices();
    await inFlight; // el correo del vencimiento original está saliendo
    expect((await cycles(x.ws.id))[0].state).toBe("sending");
    await pay(x.ws, x.userId, "durante-el-envio"); // se confirma la renovación
    release();
    expect(await run).toMatchObject({ sent: 0, lost: 1 }); // el ciclo ya no es el vigente: no se marca nada
    const rows = await cycles(x.ws.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "obsolete", notice_sent_at: null });
    // nuevo vencimiento y gracia: sin aviso propio de ese ciclo, no se borra
    setClock(addDays(T0, 95));
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "no_notice_cycle" });
    expect(await count(x.ws.id)).toEqual({ p: 1, f: 1 });
  });

  it("un worker muerto no bloquea para siempre: el arrendamiento vencido se reclama de nuevo", async () => {
    setMailTransportForTests(ok);
    const x = await fixture();
    setClock(addDays(T0, 31));
    await sql(`insert into retention_cycles(workspace_id, access_end, grace_end, state, claim_token, claim_until, attempts)
               select $1, max(ends_at), max(ends_at) + interval '30 days', 'sending', gen_random_uuid(), $2, 1 from valid_access_periods where workspace_id = $1`, [x.ws.id, addDays(T0, 31)]);
    expect(await runNotices()).toMatchObject({ sent: 0 }); // el lease aún no venció: otro worker lo tiene
    setClock(new Date(addDays(T0, 31).getTime() + 15 * 60_000));
    expect(await runNotices()).toMatchObject({ sent: 1 });
  });
});

describe("R2 · renovación compitiendo con la purga (orden real de confirmación)", () => {
  async function ready() {
    setMailTransportForTests(ok);
    const x = await fixture();
    setClock(addDays(T0, 31));
    await runNotices();
    setClock(addDays(T0, 40)); // aviso aceptado hace 9 días y gracia cumplida (día 37): la purga es legítima
    return x;
  }
  const holdWorkspace = async (wsId: string) => {
    const c = admin();
    await c.connect();
    await c.query("begin");
    await c.query("select id from workspaces where id = $1 for update", [wsId]);
    return { release: async () => { await c.query("commit"); await c.end(); } };
  };

  it("si la purga llega primero al bloqueo, se confirma legítimamente; la renovación posterior no restaura contenido pero concede acceso nuevo", async () => {
    const x = await ready();
    const { orderId } = await createOrder(x.ws as never, x.userId);
    const id = String((await sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,'approved',$2,'MXN','1000001') returning id", [orderId, PLAN.priceCents]))[0].id);
    const hold = await holdWorkspace(x.ws.id);
    const purge = purgeWorkspace(x.ws.id);
    await waitBlocked(1, "%from workspaces%");
    const renewal = handlePaymentNotification(id, "tarde");
    await waitBlocked(2, "%from workspaces%");
    await hold.release();
    expect(await purge).toEqual({ purged: true });
    await renewal;
    expect(await count(x.ws.id)).toEqual({ p: 0, f: 0 });
    expect((await sql("select count(*)::int n from valid_access_periods where workspace_id = $1 and kind = 'paid'", [x.ws.id]))[0].n).toBe(1);
  });

  it("si la renovación llega primero, la purga se cancela y el contenido sobrevive", async () => {
    const x = await ready();
    const { orderId } = await createOrder(x.ws as never, x.userId);
    const id = String((await sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,'approved',$2,'MXN','1000001') returning id", [orderId, PLAN.priceCents]))[0].id);
    const hold = await holdWorkspace(x.ws.id);
    const renewal = handlePaymentNotification(id, "primero");
    await waitBlocked(1, "%from workspaces%");
    const purge = purgeWorkspace(x.ws.id);
    await waitBlocked(2, "%from workspaces%");
    await hold.release();
    await renewal;
    expect(await purge).toEqual({ purged: false, reason: "access_active" });
    expect(await count(x.ws.id)).toEqual({ p: 1, f: 1 });
    expect(fs.readdirSync(path.join(process.env.STORAGE_DIR!, x.ws.id))).toHaveLength(1);
  });

  it("PURGE_ENABLED=false (valor por defecto) no borra nunca, ni llamando a la función directamente", async () => {
    const x = await ready();
    delete process.env.PURGE_ENABLED; resetEnvForTests();
    expect(await purgeWorkspace(x.ws.id)).toEqual({ purged: false, reason: "purge_disabled" });
    expect(await JOBS.purge()).toMatchObject({ skipped: expect.stringContaining("PURGE_ENABLED") });
    expect(await count(x.ws.id)).toEqual({ p: 1, f: 1 });
  });
});

describe("F09 · espacios no purgables (más que el lote de 200) no bloquean la limpieza de los siguientes", () => {
  it("605 espacios vencidos: 600 con aviso fallido y 5 con aviso aceptado y plazo cumplido → las 5 se purgan en la primera ejecución", async () => {
    // Datos masivos de prueba insertados con un cliente propio SIN triggers (session_replication_role), solo para esta preparación.
    const c = admin();
    await c.connect();
    try {
      await c.query("set session_replication_role = replica");
      await c.query(`insert into "user"(id, name, email, "emailVerified") select 'f9u' || g, 'n', 'f9-' || g || '@ejemplo.test', true from generate_series(1, 605) g`);
      await c.query("insert into workspaces(owner_user_id) select 'f9u' || g from generate_series(1, 605) g");
      await c.query(`insert into access_periods(workspace_id, kind, starts_at, ends_at)
                     select id, 'trial', now() - interval '120 days', now() - interval '113 days' from workspaces where owner_user_id like 'f9u%'`);
      await c.query("insert into projects(workspace_id, name) select id, 'Contenido' from workspaces where owner_user_id like 'f9u%'");
      // los 600 primeros: aviso FALLIDO; los 5 últimos: aviso aceptado hace 10 días
      await c.query(
        `insert into retention_cycles(workspace_id, access_end, grace_end, state, attempts, notice_sent_at, notice_evidence)
         select w.id, (select max(ends_at) from access_periods where workspace_id = w.id), (select max(ends_at) from access_periods where workspace_id = w.id) + interval '30 days',
                case when w.n <= 600 then 'failed' else 'sent' end, case when w.n <= 600 then 8 else 1 end,
                case when w.n <= 600 then null else now() - interval '10 days' end, case when w.n <= 600 then null else 'provider_accepted' end
           from (select id, substring(owner_user_id from 4)::int n from workspaces where owner_user_id like 'f9u%') w`, // n = orden de alta: los 5 buenos son los ÚLTIMOS
      );
    } finally { await c.end(); }
    const ids = async (sent: boolean) => (await sql(
      `select w.id from workspaces w join retention_cycles r on r.workspace_id = w.id where w.owner_user_id like 'f9u%' and (r.state = 'sent') = $1`, [sent],
    )).map((r) => r.id as string);
    const [good, bad] = [await ids(true), await ids(false)];
    expect([good.length, bad.length]).toEqual([5, 600]);
    const left = async (wsIds: string[]) => (await sql("select count(*)::int n from projects where workspace_id = any($1::uuid[])", [wsIds]))[0].n as number;
    const r1 = (await JOBS.purge()) as { purged: number; skipped: Record<string, number> };
    expect(await left(good)).toBe(0); // antes: casi nunca (la selección tomaba 200 espacios cualesquiera, sin mirar el aviso)
    expect(await left(bad)).toBe(600); // los de aviso fallido se conservan
    expect(r1.purged).toBeGreaterThanOrEqual(5);
    expect(r1.skipped.notice_failed).toBeGreaterThanOrEqual(600); // y su motivo queda informado
    // una segunda ejecución es idempotente
    expect(await left(bad)).toBe(600);
    expect(((await JOBS.purge()) as { purged: number }).purged).toBe(0);
  });
});
