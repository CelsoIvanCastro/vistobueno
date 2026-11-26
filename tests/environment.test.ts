import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { PLAN } from "@/lib/limits";
import { applyPayment, createOrder } from "@/server/billing";
import { closePool, db } from "@/server/db";
import { EnvironmentError } from "@/server/dbenv";
import { createPiece } from "@/server/pieces";
import { createProject } from "@/server/projects";
import { ensureWorkspace, loadAccess, loadUsage } from "@/server/workspace";
import { PROD_ENV, newDatabase, q, sql, useEnv } from "./helpers";

afterAll(closePool);
let restore: (() => Promise<void>) | undefined;
afterEach(async () => { await restore?.(); restore = undefined; });

// Crea un propietario en la base `url` con una orden (proveedor/modo dados) aprobada y su periodo pagado.
async function ownerWithOrder(url: string, o: { provider: string; environment: string }) {
  const userId = randomUUID();
  await q(url, `insert into "user"(id, name, email, "emailVerified") values ($1,'x',$2,true)`, [userId, `${userId}@ejemplo.test`]);
  const ws = (await q(url, "insert into workspaces(owner_user_id) values ($1) returning id", [userId]))[0].id as string;
  await q(url, "insert into access_periods(workspace_id, kind, starts_at, ends_at) values ($1,'trial', now(), now() + interval '7 days')", [ws]);
  const order = (await q(url, "insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, provider, status) values ($1,$2,24900,'MXN',30,$3,$4,'approved') returning id", [ws, userId, o.environment, o.provider]))[0].id as string;
  await q(url, "insert into access_periods(workspace_id, kind, starts_at, ends_at, order_id, paid_at, funded_by_payment) values ($1,'paid', now(), now() + interval '30 days', $2, now(), 'pago-ficticio')", [ws, order]);
  return { userId, wsId: ws, orderId: order };
}

describe("R1 · el entorno de la base se declara una vez y la aplicación cierra en falso si no coincide", () => {
  it("una base nueva de desarrollo queda declarada 'development'; la declaración es inmutable incluso para el propietario del esquema", async () => {
    expect((await sql("select kind from app_environment"))[0].kind).toBe("development");
    await expect(sql("update app_environment set kind = 'production'")).rejects.toThrow(/environment_immutable/);
    await expect(sql("delete from app_environment")).rejects.toThrow(/environment_immutable/);
    await expect(db.q("insert into app_environment(kind) values ('production')")).rejects.toThrow(/permission denied|duplicate key/); // la app no puede declararla
  });

  it("pago simulado + periodo en una base de desarrollo; la MISMA base en producción se rechaza antes de servir nada", async () => {
    // (controlamos el caso de la revisión: orden `test` aprobada y periodo pagado)
    const o = await ownerWithOrder(process.env.ADMIN_DATABASE_URL!, { provider: "dev", environment: "test" });
    expect((await loadAccess(o.wsId)).tier).toBe("paid"); // en una base de desarrollo, el beneficio de prueba es válido
    restore = await useEnv({ ...PROD_ENV, DATABASE_URL: process.env.DATABASE_URL });
    await expect(loadAccess(o.wsId)).rejects.toBeInstanceOf(EnvironmentError);
    await expect(loadAccess(o.wsId)).rejects.toMatchObject({ code: "db_environment_mismatch" });
    await expect(db.q("select 1")).rejects.toMatchObject({ code: "db_environment_mismatch" });
    await expect(createOrder({ id: o.wsId } as never, o.userId)).rejects.toBeInstanceOf(EnvironmentError); // ni siquiera crea órdenes
  });

  it("una base SIN entorno declarado (instalación heredada) no se usa hasta declararla", async () => {
    const { migrate } = await import("../scripts/migrate");
    const undeclared = await newDatabase("vb_undeclared", { upTo: "0003" });
    await q(undeclared.admin, `insert into "user"(id, name, email, "emailVerified") values ('u','x','u@ejemplo.test',true)`);
    await migrate(undeclared.admin, { dev: true }); // base con usuarios: NO se autodeclara
    expect(await q(undeclared.admin, "select kind from app_environment")).toEqual([]);
    restore = await useEnv({ DATABASE_URL: undeclared.app, APP_ENV: "development" });
    await expect(db.q("select 1")).rejects.toMatchObject({ code: "db_environment_undeclared" });
  });
});

describe("R1 · en una base declarada 'production' SQL y TypeScript solo reconocen beneficios de órdenes live de Mercado Pago", () => {
  it("test/dev/ambiguas no conceden plan ni cuotas de pago; la orden legítima sí (control positivo); idempotencia intacta", async () => {
    const prod = await newDatabase("vb_prod", { declare: "production" });
    const test = await ownerWithOrder(prod.admin, { provider: "dev", environment: "test" });
    const sandbox = await ownerWithOrder(prod.admin, { provider: "mercadopago", environment: "test" }); // sandbox de MP
    const unknown = await ownerWithOrder(prod.admin, { provider: "unknown", environment: "live" }); // ambigua: no se promueve
    const live = await ownerWithOrder(prod.admin, { provider: "mercadopago", environment: "live" });
    restore = await useEnv({ ...PROD_ENV, DATABASE_URL: prod.app });

    for (const x of [test, sandbox, unknown]) {
      expect((await loadAccess(x.wsId)).tier, "TypeScript").toBe("trial");
      expect((await db.one<{ tier: string }>("select vb_tier($1) tier", [x.wsId]))?.tier, "SQL").toBe("trial");
    }
    expect((await loadAccess(live.wsId)).tier).toBe("paid");
    expect((await db.one<{ tier: string }>("select vb_tier($1) tier", [live.wsId]))?.tier).toBe("paid");

    // cuotas efectivas, no solo la etiqueta del plan: el trial (20) vs el plan pagado (100)
    const wsTest = await ensureWorkspace(test.userId);
    const wsLive = await ensureWorkspace(live.userId);
    expect((await loadUsage(wsTest, await loadAccess(wsTest.id))).limits).toMatchObject({ pieces: PLAN.trial.pieces, projects: PLAN.trial.projects });
    expect((await loadUsage(wsLive, await loadAccess(wsLive.id))).limits).toMatchObject({ pieces: PLAN.paid.pieces, projects: PLAN.paid.projects });
    const pTest = await createProject(wsTest, "A");
    for (let i = 0; i < PLAN.trial.pieces; i++) await createPiece(wsTest, pTest, { title: `P${i}`, body: "t", alt: "" });
    await expect(createPiece(wsTest, pTest, { title: "21", body: "t", alt: "" })).rejects.toMatchObject({ code: "limit_pieces" }); // trial: tope 20
    const pLive = await createProject(wsLive, "A");
    for (let i = 0; i < PLAN.trial.pieces + 1; i++) await createPiece(wsLive, pLive, { title: `P${i}`, body: "t", alt: "" }); // pagado: pasa de 20
    // aunque la prueba ya hubiera vencido, el pago de prueba tampoco mantiene acceso
    await q(prod.admin, "update access_periods set ends_at = now() - interval '1 day', starts_at = now() - interval '8 days' where workspace_id = $1 and kind = 'trial'", [test.wsId]);
    await q(prod.admin, "update access_periods set pieces_used = 0 where workspace_id = $1", [test.wsId]);
    expect((await loadAccess(test.wsId)).tier).toBe("expired");
    await expect(createProject(wsTest, "B")).rejects.toMatchObject({ code: "access_expired" });

    // un webhook/conciliación sobre una orden de prueba NO concede nada en producción (y queda registrado)
    const o = await db.one<{ id: string }>("insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, provider) values ($1,$2,24900,'MXN',30,'test','dev') returning id", [wsTest.id, test.userId]);
    const r = await applyPayment({ id: "999001", status: "approved", amountCents: 24900, currency: "MXN", collectorId: "2000002", liveMode: false, externalReference: o!.id, updatedAt: new Date() }, "prueba");
    expect(r.outcome).toBe("rejected_mismatch");
    expect((await q(prod.admin, "select count(*)::int n from access_periods where order_id = $1", [o!.id]))[0].n).toBe(0);
    // y una orden live auténtica sigue siendo idempotente: dos entregas, un periodo
    const ok = await db.one<{ id: string }>("insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, provider) values ($1,$2,24900,'MXN',30,'live','mercadopago') returning id", [wsLive.id, live.userId]);
    const snap = { id: "999002", status: "approved" as const, amountCents: 24900, currency: "MXN", collectorId: "2000002", liveMode: true, externalReference: ok!.id, updatedAt: new Date() };
    await applyPayment(snap, "a"); await applyPayment(snap, "b");
    expect((await q(prod.admin, "select count(*)::int n from access_periods where order_id = $1", [ok!.id]))[0].n).toBe(1);
  });

  it("la procedencia de una orden es inmutable", async () => {
    const o = await ownerWithOrder(process.env.ADMIN_DATABASE_URL!, { provider: "dev", environment: "test" });
    await expect(sql("update orders set environment = 'live', provider = 'mercadopago' where id = $1", [o.orderId])).rejects.toThrow(/provenance_immutable/);
  });
});

describe("R1 · procedimiento exigible de declaración (scripts/declare-env.ts)", () => {
  const run = (url: string, ...args: string[]) =>
    spawnSync("node_modules/.bin/tsx", ["scripts/declare-env.ts", ...args], { env: { ...process.env, MIGRATE_DATABASE_URL: url }, encoding: "utf8" });

  it("producción exige confirmación, no sobrescribe, y rechaza bases con datos de prueba o de procedencia desconocida", async () => {
    const raw = await newDatabase("vb_raw", { upTo: "0003" });
    const { migrate } = await import("../scripts/migrate");
    await q(raw.admin, `insert into "user"(id, name, email, "emailVerified") values ('u1','x','u1@ejemplo.test',true)`);
    await migrate(raw.admin, { dev: false }); // con usuarios: no se autodeclara
    expect(run(raw.admin, "production").status).toBe(1); // sin --confirm: no hace nada
    const r1 = run(raw.admin, "production", "--confirm");
    expect(r1.status).toBe(2);
    expect(r1.stderr).toMatch(/usuario/);
    await q(raw.admin, "insert into orders(owner_user_id, amount_cents, currency, access_days, environment, provider) values ('u1',24900,'MXN',30,'test','dev')");
    const r2 = run(raw.admin, "production", "--confirm", "--existing-data-reviewed");
    expect(r2.status).toBe(2);
    expect(r2.stderr).toMatch(/prueba o de procedencia desconocida/);
    expect(await q(raw.admin, "select kind from app_environment")).toEqual([]); // no se declaró
    await q(raw.admin, "delete from orders");
    const r3 = run(raw.admin, "production", "--confirm", "--existing-data-reviewed");
    expect(r3.status).toBe(2); // sigue la tabla del simulador de pagos: es una base de desarrollo
    expect(r3.stderr).toMatch(/simulador/);
    await q(raw.admin, "drop table dev_provider_payments");
    expect(run(raw.admin, "production", "--confirm", "--existing-data-reviewed").status).toBe(0);
    expect((await q(raw.admin, "select kind from app_environment"))[0].kind).toBe("production");
    const again = run(raw.admin, "development", "--confirm");
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/no se sobrescribe/);
    expect((await q(raw.admin, "select kind from app_environment"))[0].kind).toBe("production");
  });
});
