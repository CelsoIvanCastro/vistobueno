import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closePool, db } from "@/server/db";
import { JOBS } from "@/server/jobs";
import { purgeWorkspace } from "@/server/retention";
import { loadAccess } from "@/server/workspace";
import { migrate } from "../scripts/migrate";
import { newDatabase, q, useEnv } from "./helpers";

afterAll(closePool);
let restore: (() => Promise<void>) | undefined;
afterEach(async () => { await restore?.(); restore = undefined; });

const decl = (url: string, kind: string, ...flags: string[]) =>
  spawnSync("node_modules/.bin/tsx", ["scripts/declare-env.ts", kind, "--confirm", ...flags], { env: { ...process.env, MIGRATE_DATABASE_URL: url }, encoding: "utf8" });

// Instalación REVISADA (hasta 0003) con datos heredados de todo tipo.
async function legacy(name: string) {
  const d = await newDatabase(name, { upTo: "0003" });
  const U = d.admin;
  const ids = { a: randomUUID(), b: randomUUID(), c: randomUUID() };
  for (const [k, id] of Object.entries(ids)) await q(U, `insert into "user"(id, name, email, "emailVerified") values ($1,$2,$3,true)`, [id, k, `${k}-${name}@ejemplo.test`]);
  const ws: Record<string, string> = {};
  for (const [k, id] of Object.entries(ids)) {
    ws[k] = (await q(U, "insert into workspaces(owner_user_id, retention_notice_at) values ($1, now() - interval '100 days') returning id", [id]))[0].id;
    await q(U, "insert into access_periods(workspace_id, kind, starts_at, ends_at) values ($1,'trial', now() - interval '60 days', now() - interval '53 days')", [ws[k]]);
  }
  // A: periodo pagado por una orden de PRUEBA (simulada)
  const oA = (await q(U, "insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, status) values ($1,$2,24900,'MXN',30,'test','approved') returning id", [ws.a, ids.a]))[0].id;
  await q(U, "insert into payments(order_id, provider_payment_id, status, amount_cents, currency, collector_id, live_mode) values ($1,'1001','approved',24900,'MXN','1000001',false)", [oA]);
  await q(U, "insert into access_periods(workspace_id, kind, starts_at, ends_at, order_id, paid_at, funded_by_payment) values ($1,'paid', now() - interval '5 days', now() + interval '25 days', $2, now() - interval '5 days', '1001')", [ws.a, oA]);
  // B: orden live con pago verificado live_mode
  const oB = (await q(U, "insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, status) values ($1,$2,24900,'MXN',30,'live','approved') returning id", [ws.b, ids.b]))[0].id;
  await q(U, "insert into payments(order_id, provider_payment_id, status, amount_cents, currency, collector_id, live_mode) values ($1,'2001','approved',24900,'MXN','2000002',true)", [oB]);
  await q(U, "insert into access_periods(workspace_id, kind, starts_at, ends_at, order_id, paid_at, funded_by_payment) values ($1,'paid', now() - interval '5 days', now() + interval '25 days', $2, now() - interval '5 days', '2001')", [ws.b, oB]);
  // C: órdenes "rejected" heredadas: una reciente (reabrible) y una vieja
  const rec = (await q(U, "insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, status, created_at) values ($1,$2,24900,'MXN',30,'test','rejected', now() - interval '1 day') returning id", [ws.c, ids.c]))[0].id;
  await q(U, "insert into payments(order_id, provider_payment_id, status, amount_cents, currency, collector_id, live_mode) values ($1,'3001','rejected',24900,'MXN','1000001',false)", [rec]);
  const old = (await q(U, "insert into orders(workspace_id, owner_user_id, amount_cents, currency, access_days, environment, status, created_at) values ($1,$2,24900,'MXN',30,'test','rejected', now() - interval '60 days') returning id", [ws.c, ids.c]))[0].id;
  await q(U, "insert into payments(order_id, provider_payment_id, status, amount_cents, currency, collector_id, live_mode) values ($1,'3002','rejected',24900,'MXN','1000001',false)", [old]);
  // contenido: proyecto normal con historial + proyecto de ejemplo con piezas exentas
  const proj = (await q(U, "insert into projects(workspace_id, name) values ($1,'Cliente') returning id", [ws.a]))[0].id;
  const piece = (await q(U, "insert into pieces(workspace_id, project_id, title) values ($1,$2,'Pieza') returning id", [ws.a, proj]))[0].id;
  const ver = (await q(U, "insert into piece_versions(workspace_id, piece_id, version_no, body, state, published_at) values ($1,$2,1,'Texto','published', now()) returning id", [ws.a, piece]))[0].id;
  // pieza con un borrador abierto al actualizar (su título publicado es irrecuperable: la 0011 no inventa uno)
  const piece2 = (await q(U, "insert into pieces(workspace_id, project_id, title) values ($1,$2,'Titulo de trabajo') returning id", [ws.a, proj]))[0].id;
  await q(U, "insert into piece_versions(workspace_id, piece_id, version_no, body, state, published_at) values ($1,$2,1,'Texto 2','published', now())", [ws.a, piece2]);
  await q(U, "insert into piece_versions(workspace_id, piece_id, version_no, body, state) values ($1,$2,2,'Texto 2 b','draft')", [ws.a, piece2]);
  const link = (await q(U, "insert into review_links(workspace_id, project_id, token_hash, expires_at) values ($1,$2,decode('aa','hex'), now() + interval '10 days') returning id", [ws.a, proj]))[0].id;
  const sess = (await q(U, "insert into review_sessions(secret_hash, link_id, display_name, expires_at) values (decode('bb','hex'),$1,'Revisora', now() + interval '5 days') returning id", [link]))[0].id;
  const com = (await q(U, "insert into comments(workspace_id, piece_id, version_id, author_kind, author_name, review_session_id, body) values ($1,$2,$3,'reviewer','Revisora',$4,'Cambia el color') returning id", [ws.a, piece, ver, sess]))[0].id;
  await q(U, "insert into decisions(workspace_id, piece_id, version_id, decision, reviewer_name, review_session_id, comment_id) values ($1,$2,$3,'changes_requested','Revisora',$4,$5)", [ws.a, piece, ver, sess, com]);
  const ex = (await q(U, "insert into projects(workspace_id, name, is_example) values ($1,'Ejemplo: Café Brasa', true) returning id", [ws.b]))[0].id;
  await q(U, "insert into pieces(workspace_id, project_id, title, counts_toward_quota) values ($1,$2,'Muestra',false)", [ws.b, ex]);
  // archivos: uno vivo y uno heredado "pending_delete" (el trigger de cuota cuenta sus 1500 bytes)
  await q(U, "insert into storage_objects(workspace_id, storage_key, bytes, mime, status) values ($1,$2,500,'image/png','ready'), ($1,$3,1000,'image/png','pending_delete')", [ws.a, `${ws.a}/${randomUUID()}`, `${ws.a}/${randomUUID()}`]);
  return { ...d, ids, ws, orders: { oA, oB, rec, old }, proj };
}
const counts = (url: string) => q(url, `select (select count(*)::int from "user") users, (select count(*)::int from projects) projects, (select count(*)::int from piece_versions) versions,
  (select count(*)::int from decisions) decisions, (select count(*)::int from comments) comments, (select count(*)::int from payments) payments, (select count(*)::int from orders) orders`).then((r) => r[0]);

describe("migraciones: instalación limpia y actualización desde el esquema revisado", () => {
  it("instalación limpia: aplica 0001–0016 en orden, declara 'development' (base vacía) y es idempotente", async () => {
    const d = await newDatabase("vb_clean");
    const names = (await q(d.admin, "select name from schema_migrations order by name")).map((r) => r.name as string);
    expect(names.filter((n) => n.startsWith("db/migrations/")).map((n) => n.slice(14, 18))).toEqual(["0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011", "0012", "0013", "0014", "0015", "0016"]);
    expect((await q(d.admin, "select kind from app_environment"))[0].kind).toBe("development");
    expect(await migrate(d.admin, { dev: true })).toEqual([]); // sin pendientes
  });

  it("actualización: conserva usuarios, proyectos, versiones, decisiones y pagos; valores iniciales seguros; los datos ambiguos no ganan permisos", async () => {
    const d = await legacy("vb_upgrade");
    const before = await counts(d.admin);
    const applied = await migrate(d.admin, { dev: true });
    expect(applied.map((n) => n.slice(14, 18)).filter((x) => /^\d{4}$/.test(x))).toEqual(["0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011", "0012", "0013", "0014", "0015", "0016"]);
    expect(await counts(d.admin)).toEqual(before); // nada se perdió
    // base con datos: NO se autodeclara (hay que hacerlo con el procedimiento exigible)
    expect(await q(d.admin, "select kind from app_environment")).toEqual([]);
    // procedencia: la orden de prueba y las ambiguas quedan 'unknown'; solo la live con pagos live_mode verificados es 'mercadopago'
    const ord = Object.fromEntries((await q(d.admin, "select id, provider, environment from orders")).map((r) => [r.id, r]));
    expect(ord[d.orders.oA]).toMatchObject({ provider: "unknown", environment: "test" });
    expect(ord[d.orders.oB]).toMatchObject({ provider: "mercadopago", environment: "live" });
    expect((await q(d.admin, "select provider from payments where provider_payment_id = '2001'"))[0].provider).toBe("mercadopago");
    // órdenes rechazadas heredadas: la reciente se reabre (el rechazo era de UN intento); la vieja no
    expect((await q(d.admin, "select status from orders where id = $1", [d.orders.rec]))[0].status).toBe("pending");
    expect((await q(d.admin, "select status from orders where id = $1", [d.orders.old]))[0].status).toBe("rejected");
    expect((await q(d.admin, "select count(*)::int n from orders where closes_at is null"))[0].n).toBe(0);
    // la cola de borrado hereda los pending_delete (con sus bytes) y la fila viva se conserva
    expect((await q(d.admin, "select bytes, reason from storage_deletions"))[0]).toMatchObject({ bytes: 1000, reason: "legacy_pending_delete" });
    expect((await q(d.admin, "select status, bytes from storage_objects"))).toEqual([{ status: "ready", bytes: 500 }]);
    expect(Number((await q(d.admin, "select storage_bytes from workspaces where id = $1", [d.ws.a]))[0].storage_bytes)).toBe(1500); // aún contados
    // piezas de ejemplo heredadas: no se reclasifican ni se borran
    expect((await q(d.admin, "select counts_toward_quota from pieces where title = 'Muestra'"))[0].counts_toward_quota).toBe(false);
    expect(await q(d.admin, "select 1 from retention_cycles")).toEqual([]); // los avisos viejos no se convierten en ciclos
    // 0011: el título pasa a la versión. Sin borrador abierto se rellena con el título vigente (aun con el acceso vencido y
    // siendo versiones publicadas inmutables); con borrador abierto queda NULL (no se inventa) y las versiones siguen inmutables
    expect((await q(d.admin, "select v.title from piece_versions v join pieces p on p.id = v.piece_id where p.title = 'Pieza'"))[0].title).toBe("Pieza");
    expect((await q(d.admin, "select v.title from piece_versions v join pieces p on p.id = v.piece_id where p.title = 'Titulo de trabajo' order by v.version_no")).map((r) => r.title)).toEqual([null, null]);
    await expect(q(d.admin, "update piece_versions set body = 'x' where state = 'published'")).rejects.toThrow(/version_immutable/);
  });

  it("0013→0014 (G04): los mensajes vivos se ligan al usuario que tiene esa dirección; los sin usuario se cancelan y pierden el cuerpo; lo terminado no se toca", async () => {
    const d = await newDatabase("vb_g04", { upTo: "0013", declare: "development" });
    const U = d.admin;
    const uid = randomUUID();
    await q(U, `insert into "user"(id, name, email, "emailVerified") values ($1,'u','con-usuario@ejemplo.test',true)`, [uid]);
    const ins = (email: string, state: string, body: string | null) =>
      q(U, `insert into outbound_mail(kind, to_email, subject, body, state, expires_at) values ('password_reset', $1, 's', $2, $3, now() + interval '1 hour')`, [email, body, state]);
    await ins("con-usuario@ejemplo.test", "pending", "enlace 1");
    await ins("sin-usuario@ejemplo.test", "pending", "enlace 2");
    await ins("sin-usuario@ejemplo.test", "sending", "enlace 3");
    await ins("historico@ejemplo.test", "sent", null);
    expect(await migrate(U, { dev: true })).toEqual(expect.arrayContaining([expect.stringContaining("0014")]));
    const r = Object.fromEntries((await q(U, "select to_email, state, body, user_id, last_error from outbound_mail order by created_at")).map((x) => [x.to_email + ":" + x.state + (x.last_error ?? ""), x]));
    expect(r["con-usuario@ejemplo.test:pending"]).toMatchObject({ user_id: uid, body: "enlace 1" }); // ligado a la identidad vigente
    const orphans = (await q(U, "select state, body, user_id, last_error from outbound_mail where to_email = 'sin-usuario@ejemplo.test'"));
    expect(orphans.every((x) => x.state === "expired" && x.body === null && x.user_id === null && x.last_error === "no_user")).toBe(true); // sin reconstruir usuarios
    expect(orphans).toHaveLength(2);
    expect((await q(U, "select state, user_id from outbound_mail where to_email = 'historico@ejemplo.test'"))[0]).toEqual({ state: "sent", user_id: null }); // lo histórico intacto
    expect((await q(U, "select convalidated from pg_constraint where conname = 'outbound_mail_has_user'"))[0].convalidated).toBe(false); // NOT VALID: lo histórico no se invalida
    expect(await q(U, "select * from deleted_user_ids")).toEqual([]); // tabla de marcas creada y vacía
  });

  it("transición: producción se rechaza con datos de prueba; desarrollo se declara; entonces TS y SQL aplican la procedencia, y la purga ignora el aviso heredado", async () => {
    const d = await legacy("vb_transition");
    await migrate(d.admin, { dev: true });
    const prod = decl(d.admin, "production", "--existing-data-reviewed");
    expect(prod.status).toBe(2); // hay órdenes de prueba / procedencia desconocida (y el simulador)
    expect(await q(d.admin, "select kind from app_environment")).toEqual([]);
    expect(decl(d.admin, "development").status).toBe(0);
    restore = await useEnv({ DATABASE_URL: d.app, APP_ENV: "development", PURGE_ENABLED: "true" });
    // en una base de DESARROLLO el beneficio de la orden de prueba es válido (A) y el de la live ambigua no (B: entorno 'live' ≠ 'test')
    expect((await loadAccess(d.ws.a)).tier).toBe("paid");
    expect((await loadAccess(d.ws.b)).tier).toBe("expired");
    expect((await db.one<{ t: string }>("select vb_tier($1) t", [d.ws.a]))?.t).toBe("paid");
    // el espacio C venció hace mucho y tiene `retention_notice_at` heredado de hace 100 días: NO autoriza purgar
    // (el espacio C está vencido: la alta se hace con el trigger de acceso desactivado, como lo habría dejado el pasado)
    await q(d.admin, "alter table projects disable trigger user");
    await q(d.admin, "insert into projects(workspace_id, name) values ($1,'Contenido de C')", [d.ws.c]);
    await q(d.admin, "alter table projects enable trigger user");
    expect(await purgeWorkspace(d.ws.c)).toEqual({ purged: false, reason: "no_notice_cycle" });
    expect((await q(d.admin, "select count(*)::int n from projects where workspace_id = $1", [d.ws.c]))[0].n).toBe(1);
    const purge = (await JOBS.purge()) as { purged: number };
    expect(purge.purged).toBe(0);
  });

  it("recuperación realista: una migración fallida se revierte entera (DDL transaccional) y se reanuda al corregir; no hay 'rollback' hacia atrás", async () => {
    const d = await newDatabase("vb_failmig", { upTo: "0006" });
    await q(d.admin, "create table storage_deletions(estorbo int)"); // choca con 0007
    await expect(migrate(d.admin, { dev: true })).rejects.toThrow(/Falló db\/migrations\/0007/);
    expect((await q(d.admin, "select count(*)::int n from schema_migrations where name like '%0007%'"))[0].n).toBe(0);
    expect((await q(d.admin, "select count(*)::int n from information_schema.columns where table_name = 'storage_objects' and column_name = 'written_at'"))[0].n).toBe(0); // nada quedó a medias
    await q(d.admin, "drop table storage_deletions");
    expect((await migrate(d.admin, { dev: true })).map((n) => n.slice(14, 18))).toContain("0007");
    expect((await q(d.admin, "select count(*)::int n from information_schema.columns where table_name = 'storage_objects' and column_name = 'written_at'"))[0].n).toBe(1);
  });
});
