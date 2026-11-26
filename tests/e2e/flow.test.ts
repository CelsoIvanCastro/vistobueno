import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhook } from "@/server/devpay";
import { Browser, BASE, idFrom, png, registerVerified, sql } from "./browser";

const objectIds = async (pieceId: string) => (await sql<{ image_object_id: string }>("select image_object_id from piece_versions where piece_id = $1 and image_object_id is not null", [pieceId])).map((r) => r.image_object_id);

async function ownerWithPiece(opts: { publish?: boolean; link?: boolean } = {}) {
  const o = await registerVerified();
  const p = await o.b.act("project.create", { name: "Cliente Uno" });
  expect(p.status).toBe(200);
  const projectId = idFrom(p.body.next);
  const pc = await o.b.act("piece.create", { project_id: projectId, title: "Cartel", body: "Texto original", alt: "Cartel de prueba", notes: "NOTA-INTERNA-E2E" }, await png());
  expect(pc.status).toBe(200);
  const pieceId = idFrom(pc.body.next);
  if (opts.publish !== false) expect((await o.b.act("piece.publish", { piece_id: pieceId })).status).toBe(200);
  let token = "";
  if (opts.link !== false) {
    const l = await o.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
    expect(l.status).toBe(303);
    const page = await (await o.b.req(`/app/proyectos/${projectId}`)).text();
    token = page.match(/value="[^"]*\/r\/([A-Za-z0-9_-]{43})"/)![1];
  }
  return { ...o, projectId, pieceId, token };
}

describe("ciclo completo propietario ↔ cliente desde navegadores distintos", () => {
  it("crea, publica, comparte; el cliente comenta, pide cambios; se publica v2 y se aprueba; recargar conserva todo", async () => {
    const o = await ownerWithPiece();
    const client = new Browser(); // otro navegador, otra jarra de cookies, otro origen
    // entrada con secreto: sesión restringida y redirección SIN el secreto
    const entry = await client.req(`/r/${o.token}`);
    expect(entry.status).toBe(303);
    expect(entry.headers.get("location")).toBe("/review"); // relativa: no depende del host que vea el proxy
    expect(entry.headers.get("location")).not.toContain(o.token);
    expect(entry.headers.get("referrer-policy")).toBe("no-referrer");
    expect(entry.headers.get("cache-control")).toContain("no-store");
    const ck = client.cookie("vb_rv")!;
    expect(ck.path).toBe("/review");
    expect(ck.attrs).toMatch(/HttpOnly/i);
    expect(ck.attrs).toMatch(/SameSite=Lax/i);
    // la cookie del cliente no existe fuera de /review y no da acceso al área del propietario
    expect((await client.req("/app")).status).toBe(307);
    expect((await client.req("/api/export")).status).toBe(401);

    const list = await (await client.req("/review")).text();
    expect(list).toContain("Cartel");
    expect(list).not.toContain("NOTA-INTERNA-E2E");
    const imageId = (await objectIds(o.pieceId))[0];
    const img = await client.req(`/review/file/${imageId}`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(img.headers.get("cache-control")).toContain("no-store");
    expect(img.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await new Browser().req(`/review/file/${imageId}`)).status).toBe(404); // sin sesión, ni con la ruta exacta

    // visitar páginas (GET) nunca decide nada
    await client.req(`/review/piezas/${o.pieceId}`);
    expect((await sql("select count(*)::int n from decisions where piece_id = $1", [o.pieceId]))[0].n).toBe(0);
    expect((await client.req(`/review/act/decide?piece_id=${o.pieceId}&decision=approved`)).status).toBe(405);

    const v1 = (await sql<{ id: string }>("select id from piece_versions where piece_id = $1 and version_no = 1", [o.pieceId]))[0].id;
    // sin nombre no se puede comentar
    expect((await client.review("comment", { piece_id: o.pieceId, version_id: v1, body: "hola" })).body.error).toBe("name_required");
    expect((await client.review("name", { name: "Marta (cliente)", piece_id: o.pieceId })).status).toBe(200);
    expect((await client.review("comment", { piece_id: o.pieceId, version_id: v1, body: "El logo se ve chico" })).status).toBe(200);
    // solicitar cambios exige comentario
    expect((await client.review("decide", { piece_id: o.pieceId, version_id: v1, decision: "changes_requested", comment: "" })).body.error).toBe("comment_required");
    expect((await client.review("decide", { piece_id: o.pieceId, version_id: v1, decision: "changes_requested", comment: "Subir el logo 20%" })).status).toBe(200);

    // el propietario, en su navegador, lo ve tras recargar
    const piecePage = await (await o.b.req(`/app/piezas/${o.pieceId}`)).text();
    expect(piecePage).toContain("El logo se ve chico");
    expect(piecePage).toContain("Cambios solicitados");

    // el propietario responde, resuelve (no aprueba) y publica v2
    const commentId = (await sql<{ id: string }>("select id from comments where piece_id = $1 and author_kind = 'reviewer' order by created_at limit 1", [o.pieceId]))[0].id;
    expect((await o.b.act("comment.reply", { piece_id: o.pieceId, version_id: v1, parent_id: commentId, body: "Hecho, va la v2" })).status).toBe(200);
    expect((await o.b.act("comment.resolve", { piece_id: o.pieceId, comment_id: commentId })).status).toBe(200);
    expect(await (await o.b.req(`/app/piezas/${o.pieceId}`)).text()).toContain("Cambios solicitados"); // resolver no cambió el estado
    expect((await o.b.act("piece.save", { piece_id: o.pieceId, title: "Cartel", body: "Texto corregido", alt: "Cartel de prueba", image_action: "keep" })).body.ok).toBe(true);
    expect((await o.b.act("piece.publish", { piece_id: o.pieceId })).status).toBe(200);

    // el cliente tenía abierta la v1: su decisión se rechaza como obsoleta
    expect((await client.review("decide", { piece_id: o.pieceId, version_id: v1, decision: "approved" })).body.error).toBe("stale_version");
    const v2 = (await sql<{ id: string }>("select id from piece_versions where piece_id = $1 and version_no = 2", [o.pieceId]))[0].id;
    const reviewPage = await (await client.req(`/review/piezas/${o.pieceId}`)).text();
    expect(reviewPage).toContain("Texto corregido");
    expect((await client.review("decide", { piece_id: o.pieceId, version_id: v2, decision: "approved" })).status).toBe(200);
    // un reintento de transporte (mismo identificador de envío) no duplica el historial
    const sub = randomUUID();
    expect((await client.review("decide", { piece_id: o.pieceId, version_id: v2, decision: "approved", submission_id: sub })).body.result).toBe("decided"); // acción nueva legítima
    expect((await client.review("decide", { piece_id: o.pieceId, version_id: v2, decision: "approved", submission_id: sub })).body.result).toBe("already"); // su reintento
    const rows = await sql<{ decision: string; version_no: number }>("select d.decision, v.version_no from decisions d join piece_versions v on v.id = d.version_id where d.piece_id = $1 order by d.id", [o.pieceId]);
    expect(rows).toEqual([{ decision: "changes_requested", version_no: 1 }, { decision: "approved", version_no: 2 }, { decision: "approved", version_no: 2 }]);
    // otra "pestaña/navegador" del propietario ve Aprobado
    expect(await (await o.b.req(`/app/piezas/${o.pieceId}`)).text()).toContain("Aprobado");
  });

  it("revocar el enlace corta de inmediato a quien ya tenía sesión; un enlace vencido tampoco funciona", async () => {
    const o = await ownerWithPiece();
    const c = new Browser();
    await c.req(`/r/${o.token}`);
    expect((await c.req("/review")).status).toBe(200);
    const imageId = (await objectIds(o.pieceId))[0];
    const link = (await sql<{ id: string }>("select id from review_links where project_id = $1", [o.projectId]))[0];
    expect((await o.b.act("link.revoke", { link_id: link.id, project_id: o.projectId })).status).toBe(200);
    const after = await c.req("/review");
    expect(after.status).toBe(307);
    expect((await c.req(`/review/file/${imageId}`)).status).toBe(404);
    expect((await c.review("name", { name: "X" })).status).toBe(401);
    expect((await new Browser().req(`/r/${o.token}`)).headers.get("location")).toContain("/enlace-no-disponible");

    const o2 = await ownerWithPiece();
    await sql("update review_links set expires_at = now() - interval '1 minute' where project_id = $1", [o2.projectId]);
    expect((await new Browser().req(`/r/${o2.token}`)).headers.get("location")).toContain("/enlace-no-disponible");
  });

  it("el revisor no ve borradores ni notas internas ni otros proyectos, y no llega a rutas de propietario", async () => {
    const o = await ownerWithPiece();
    const draft = await o.b.act("piece.create", { project_id: o.projectId, title: "Pieza solo borrador", body: "TEXTO-BORRADOR-SECRETO", alt: "" });
    const other = await registerVerified();
    const otherPiece = (await other.b.act("piece.create", { project_id: idFrom((await other.b.act("project.create", { name: "Ajeno" })).body.next), title: "Pieza ajena", body: "ajena", alt: "" }));
    await other.b.act("piece.publish", { piece_id: idFrom(otherPiece.body.next) });
    const c = new Browser();
    await c.req(`/r/${o.token}`);
    const list = await (await c.req("/review")).text();
    expect(list).not.toContain("Pieza solo borrador");
    expect(list).not.toContain("TEXTO-BORRADOR-SECRETO");
    expect((await c.req(`/review/piezas/${idFrom(draft.body.next)}`)).status).toBe(404);
    expect((await c.req(`/review/piezas/${idFrom(otherPiece.body.next)}`)).status).toBe(404);
    for (const p of ["/app", "/app/cuenta", "/app/soporte", "/api/export", `/app/proyectos/${o.projectId}`]) expect([307, 401]).toContain((await c.req(p)).status);
    expect((await c.act("project.create", { name: "Intruso" })).status).toBe(401);
  });
});

describe("aislamiento entre propietarios por HTTP (cambiando identificadores)", () => {
  it("B no lee, modifica, exporta, borra ni descarga archivos de A", async () => {
    const A = await ownerWithPiece({ link: false });
    const B = await registerVerified();
    const bProject = idFrom((await B.b.act("project.create", { name: "Proyecto de B" })).body.next);
    const objectId = (await objectIds(A.pieceId))[0];
    for (const p of [`/app/proyectos/${A.projectId}`, `/app/piezas/${A.pieceId}`]) expect((await B.b.req(p)).status).toBe(404);
    expect((await B.b.req(`/api/files/${objectId}`)).status).toBe(404);
    expect((await A.b.req(`/api/files/${objectId}`)).status).toBe(200);
    expect((await new Browser().req(`/api/files/${objectId}`)).status).toBe(401);
    for (const [action, f] of [
      ["project.rename", { id: A.projectId, name: "Hackeado" }], ["project.archive", { id: A.projectId }], ["project.delete", { id: A.projectId, confirm: "Cliente Uno" }],
      ["piece.save", { piece_id: A.pieceId, body: "x", alt: "", image_action: "keep" }], ["piece.publish", { piece_id: A.pieceId }], ["piece.delete", { piece_id: A.pieceId, project_id: bProject, confirm: "on" }],
      ["comment.reply", { piece_id: A.pieceId, version_id: randomUUID(), body: "x" }], ["link.create", { project_id: A.projectId }],
    ] as [string, Record<string, string>][]) {
      const r = await B.b.act(action, f);
      expect(r.status, action).toBe(404);
    }
    const exp = await (await B.b.req("/api/export")).text();
    for (const secret of [A.projectId, A.pieceId, objectId, "Cliente Uno", "Texto original", "NOTA-INTERNA-E2E"]) expect(exp).not.toContain(secret);
    expect((await sql("select name from projects where id = $1", [A.projectId]))[0].name).toBe("Cliente Uno");
    expect((await sql("select count(*)::int n from pieces where id = $1", [A.pieceId]))[0].n).toBe(1);
  });
});

describe("límites en el borde HTTP y subidas (B11, B6)", () => {
  it("rechaza cuerpos demasiado grandes y archivos con contenido no permitido", async () => {
    const o = await registerVerified();
    const projectId = idFrom((await o.b.act("project.create", { name: "P" })).body.next);
    const big = await o.b.req("/api/act/project.create", { raw: JSON.stringify({ name: "x".repeat(70_000) }), accept: "application/json" });
    expect(big.status).toBe(413);
    const bigAuth = await new Browser().req("/api/auth/sign-in/email", { raw: JSON.stringify({ email: "a@b.co", password: "x".repeat(20_000) }) });
    expect(bigAuth.status).toBe(413);
    const huge = new FormData();
    huge.set("project_id", projectId); huge.set("title", "x"); huge.set("image", new File([new Uint8Array(4_700_000)], "x.png", { type: "image/png" }));
    expect((await o.b.req("/api/act/piece.create", { fd: huge, accept: "application/json" })).status).toBe(413);
    const fake = await o.b.act("piece.create", { project_id: projectId, title: "Falso", body: "", alt: "" }, Buffer.from("MZ programa disfrazado".padEnd(100, " ")), "foto.png", "image/png");
    expect(fake.status).toBe(415);
    const svg = await o.b.act("piece.create", { project_id: projectId, title: "Svg", body: "", alt: "" }, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), "x.svg", "image/svg+xml");
    expect(svg.status).toBe(415);
    const ok = await o.b.act("piece.create", { project_id: projectId, title: "Real", body: "", alt: "" }, await png(), "foto.png", "image/png");
    expect(ok.status).toBe(200);
  });
});

describe("CSRF y origen (B02), CORS (B14), cabeceras y archivos expuestos (B01, B15)", () => {
  it("mutaciones con cookies sin Origin propio se rechazan; con Origin correcto funcionan; webhooks se rigen por firma", async () => {
    const o = await registerVerified();
    for (const origin of [null, "https://evil.example", "http://localhost:3999", "null"]) {
      const r = await o.b.req("/api/act/project.create", { form: { name: "CSRF" }, origin, accept: "application/json" });
      expect(r.status, String(origin)).toBe(403);
    }
    expect((await o.b.req("/api/auth/sign-out", { json: {}, origin: "https://evil.example" })).status).toBe(403);
    expect((await o.b.req("/api/act/project.create", { form: { name: "CSRF" }, origin: null, headers: { "sec-fetch-site": "cross-site" }, accept: "application/json" })).status).toBe(403);
    // Lo que envía un navegador real bajo Referrer-Policy: same-origin/no-referrer: Origin "null" + Sec-Fetch-Site same-origin
    expect((await o.b.req("/api/act/project.create", { form: { name: "OK" }, origin: "null", headers: { "sec-fetch-site": "same-origin" }, accept: "application/json" })).status).toBe(200);
    // ...pero "null" desde un contexto de otro sitio (iframe con sandbox, página data:) sigue rechazado
    expect((await o.b.req("/api/act/project.create", { form: { name: "CSRF" }, origin: "null", headers: { "sec-fetch-site": "cross-site" }, accept: "application/json" })).status).toBe(403);
    expect((await sql("select count(*)::int n from projects p join workspaces w on w.id = p.workspace_id join \"user\" u on u.id = w.owner_user_id where u.email = $1 and p.name = 'CSRF'", [o.email]))[0].n).toBe(0);
    expect((await sql("select count(*)::int n from security_events where kind = 'csrf_blocked'"))[0].n).toBeGreaterThanOrEqual(4);
    const hook = await new Browser().req("/api/webhooks/mercadopago?data.id=1", { raw: "{}", origin: "https://evil.example" });
    expect(hook.status).toBe(401); // no 403 de origen: llegó al verificador de firma
  });

  it("B14: sin cabeceras CORS ni siquiera ante preflight de un origen ajeno", async () => {
    for (const p of ["/api/act/project.create", "/api/export", "/ayuda", "/api/webhooks/mercadopago"]) {
      const pre = await new Browser().req(p, { method: "OPTIONS", origin: "https://evil.example", headers: { "access-control-request-method": "POST" } });
      expect(pre.headers.get("access-control-allow-origin")).toBeNull();
      const get = await new Browser().req(p, { method: "GET", headers: { origin: "https://evil.example" } });
      expect(get.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("cabeceras de seguridad; contenido privado no cacheable; sin HSTS en desarrollo", async () => {
    const pub = await new Browser().req("/ayuda");
    expect(pub.headers.get("content-security-policy")).toMatch(/frame-ancestors 'none'/);
    expect(pub.headers.get("content-security-policy")).toMatch(/object-src 'none'/);
    expect(pub.headers.get("x-content-type-options")).toBe("nosniff");
    expect(pub.headers.get("x-frame-options")).toBe("DENY");
    expect(pub.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(pub.headers.get("x-powered-by")).toBeNull();
    expect(pub.headers.get("strict-transport-security")).toBeNull();
    // entorno de pruebas: nada se indexa (cabecera, robots y sitemap) y la salud no revela nada más que ok
    expect(pub.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(await (await new Browser().req("/robots.txt")).text()).toMatch(/Disallow: \/\s*$/);
    expect(await (await new Browser().req("/sitemap.xml")).text()).not.toContain("<url>");
    const health = await new Browser().req("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    const o = await registerVerified();
    for (const p of ["/app", "/app/cuenta", "/api/export", "/review"]) {
      const r = await o.b.req(p);
      expect(r.headers.get("cache-control"), p).toContain("no-store");
      expect(r.headers.get("referrer-policy"), p).toBe("same-origin");
    }
  });

  it("B01: la instancia en modo producción emite HSTS (sin preload ni includeSubDomains) y no expone rutas de desarrollo", async () => {
    const P = process.env.E2E_PROD_BASE!;
    const r = await fetch(`${P}/ayuda`);
    const hsts = r.headers.get("strict-transport-security")!;
    expect(hsts).toBe("max-age=31536000");
    expect(hsts).not.toMatch(/preload|includeSubDomains/i);
    // producción: lo público se indexa (sin noindex), robots deja fuera lo privado y el sitemap trae el origen canónico
    expect(r.headers.get("x-robots-tag")).toBeNull();
    const rob = await (await fetch(`${P}/robots.txt`)).text();
    expect(rob).toMatch(/Disallow: \/app/);
    expect(rob).toContain("Sitemap: https://");
    // esta instancia de producción apunta a una base declarada «development»: la salud cierra en falso (503) sin detalles
    const ph = await fetch(`${P}/api/health`);
    expect(ph.status).toBe(503);
    expect(await ph.json()).toEqual({ ok: false });
    expect((await fetch(`${P}/dev/outbox`)).status).toBe(404);
    const dev = await fetch(`${P}/api/dev/pay`, { method: "POST", headers: { origin: "https://vistobueno.test", "content-type": "application/json" }, body: "{}" });
    expect(dev.status).toBe(404);
    expect((await fetch(`${P}/api/jobs/housekeeping`)).status).toBe(404); // sin CRON_SECRET no existe
    expect((await fetch(`${P}/dev/mp/checkout?order=${randomUUID()}`)).status).toBe(404);
  });

  it("B15: no se publican .env, Git, respaldos ni listados de carpetas", async () => {
    for (const p of ["/.env", "/.env.local", "/.git/config", "/.git/HEAD", "/.data/", "/node_modules/", "/_next/", "/_next/static/", "/public/", "/src/", "/package.json", "/db/migrations/0001_init.sql", "/backup.sql", "/dump.sql", "/api/", "/admin", "/admin/login", "/wp-admin"]) {
      const r = await new Browser().page(p); // sigue la normalización de "/" final
      expect(r.status, p).toBe(404);
    }
  });

  it("jobs: solo con CRON_SECRET", async () => {
    const b = new Browser();
    expect((await b.req("/api/jobs/housekeeping")).status).toBe(401);
    expect((await b.req("/api/jobs/housekeeping", { headers: { authorization: "Bearer incorrecto-incorrecto" } })).status).toBe(401);
    const ok = await b.req("/api/jobs/housekeeping", { headers: { authorization: `Bearer ${process.env.E2E_CRON}` } });
    expect(ok.status).toBe(200);
    expect((await b.req("/api/jobs/inexistente", { headers: { authorization: `Bearer ${process.env.E2E_CRON}` } })).status).toBe(404);
  });
});

describe("cobro (simulador local de pago con webhook firmado; NO es Mercado Pago)", () => {
  const secret = () => process.env.E2E_WEBHOOK_SECRET!;
  const hook = (b: Browser, id: string, sig?: string, reqId = randomUUID()) =>
    b.req(`/api/webhooks/mercadopago?data.id=${id}`, { raw: JSON.stringify({ type: "payment", data: { id }, live_mode: false }), headers: { "x-request-id": reqId, "x-signature": sig ?? signWebhook(secret(), id, reqId) } });

  it("el importe lo fija el servidor; el pago aprobado se activa solo con webhook firmado y consulta al proveedor", async () => {
    const o = await registerVerified();
    // un campo de precio manipulado en el formulario se ignora
    const co = await o.b.req("/api/act/billing.checkout", { form: { amount: "100", currency: "USD", days: "3650", plan: "gratis", return: "/app/cuenta" } });
    expect(co.status).toBe(303);
    const orderId = new URL(co.headers.get("location")!).searchParams.get("order")!;
    const order = (await sql("select amount_cents, currency, access_days, status, environment from orders where id = $1", [orderId]))[0];
    expect(order).toMatchObject({ amount_cents: 24900, currency: "MXN", access_days: 30, status: "pending", environment: "test" });
    // volver de la pasarela con success en la URL NO concede acceso
    const back = await (await o.b.req(`/app/cuenta?orden=${orderId}&status=approved&collection_status=approved`)).text();
    expect(back).not.toContain("Plan pagado activo");
    expect((await sql("select count(*)::int n from access_periods where kind = 'paid'"))[0].n).toBeGreaterThanOrEqual(0);

    // el simulador crea el pago y envía el webhook firmado
    expect((await o.b.req(`/dev/mp/checkout?order=${orderId}`)).status).toBe(200);
    const pay = await o.b.req("/api/dev/pay", { form: { order: orderId, outcome: "approved" } });
    expect(pay.status).toBe(303);
    expect(new URL(pay.headers.get("location")!, BASE()).searchParams.get("sim")).toBe("200");
    expect(await (await o.b.req("/app/cuenta")).text()).toContain("Plan pagado activo");
    const periods = await sql("select id from access_periods where order_id = $1", [orderId]);
    expect(periods).toHaveLength(1);

    // webhooks repetidos y concurrentes: un solo periodo
    const pid = (await sql<{ id: string }>("select id from dev_provider_payments where order_id = $1", [orderId]))[0].id;
    const rs = await Promise.all(Array.from({ length: 8 }, () => hook(new Browser(), String(pid))));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect((await sql("select count(*)::int n from access_periods where order_id = $1", [orderId]))[0].n).toBe(1);
  });

  it("webhook sin firma, con firma incorrecta, de otro id o con cuerpo ilegible no activa nada", async () => {
    const o = await registerVerified();
    const co = await o.b.req("/api/act/billing.checkout", { form: { return: "/app/cuenta" } });
    const orderId = new URL(co.headers.get("location")!).searchParams.get("order")!;
    const pid = String((await sql<{ id: string }>("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,'approved',24900,'MXN','1000001') returning id", [orderId]))[0].id);
    const b = new Browser();
    const reqId = randomUUID();
    expect((await b.req(`/api/webhooks/mercadopago?data.id=${pid}`, { raw: "{}" })).status).toBe(401);
    expect((await hook(b, pid, "ts=1,v1=deadbeef")).status).toBe(401);
    expect((await hook(b, pid, signWebhook("secreto-equivocado", pid, reqId), reqId)).status).toBe(401);
    expect((await hook(b, pid, signWebhook(secret(), "999999", reqId), reqId)).status).toBe(401); // firma de otro id
    expect((await b.req(`/api/webhooks/mercadopago?data.id=${pid}`, { raw: "no-json", headers: { "x-request-id": reqId, "x-signature": signWebhook(secret(), pid, reqId) } })).status).toBe(400);
    expect((await sql("select count(*)::int n from access_periods where order_id = $1", [orderId]))[0].n).toBe(0);
    expect((await sql("select status from orders where id = $1", [orderId]))[0].status).toBe("pending");
    expect((await sql("select count(*)::int n from security_events where kind = 'webhook_bad_signature'"))[0].n).toBeGreaterThanOrEqual(4);
    // con firma correcta, ahora sí
    expect((await hook(b, pid)).status).toBe(200);
    expect((await sql("select count(*)::int n from access_periods where order_id = $1", [orderId]))[0].n).toBe(1);
  });

  it("pago de otro vendedor/moneda/importe/entorno no activa; devolución desde el simulador retira el periodo", async () => {
    const o = await registerVerified();
    const orderId = new URL((await o.b.req("/api/act/billing.checkout", { form: { return: "/app/cuenta" } })).headers.get("location")!).searchParams.get("order")!;
    for (const [amt, cur, col, live] of [[100, "MXN", "1000001", false], [24900, "USD", "1000001", false], [24900, "MXN", "999999", false], [24900, "MXN", "1000001", true]] as const) {
      const id = String((await sql<{ id: string }>("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id, live_mode) values ($1,'approved',$2,$3,$4,$5) returning id", [orderId, amt, cur, col, live]))[0].id);
      expect((await hook(new Browser(), id)).status).toBe(200); // recibido y registrado, pero sin efecto
    }
    expect((await sql("select count(*)::int n from access_periods where order_id = $1", [orderId]))[0].n).toBe(0);
    expect((await sql("select count(*)::int n from payment_events where order_id = $1 and outcome = 'rejected_mismatch'", [orderId]))[0].n).toBe(4);
    await o.b.req("/api/dev/pay", { form: { order: orderId, outcome: "approved" } });
    expect((await sql("select count(*)::int n from access_periods where order_id = $1 and revoked_at is null", [orderId]))[0].n).toBe(1);
    const pid = (await sql<{ id: string }>("select id from dev_provider_payments where order_id = $1 and amount_cents = 24900 and currency = 'MXN' and collector_id = '1000001' and live_mode = false order by id desc limit 1", [orderId]))[0].id;
    await o.b.req("/api/dev/pay", { form: { order: orderId, outcome: "refunded", payment: String(pid) } });
    expect((await sql("select count(*)::int n from access_periods where order_id = $1 and revoked_at is not null", [orderId]))[0].n).toBe(1);
    expect(await (await o.b.req("/app/cuenta")).text()).not.toContain("Plan pagado activo");
  });
});

describe("exportación, soporte y eliminación de cuenta por HTTP", () => {
  it("exporta solo lo propio; el soporte guarda un registro privado y no afirma envío; eliminar pide contraseña", async () => {
    const o = await ownerWithPiece({ link: false });
    const exp = await o.b.req("/api/export");
    expect(exp.headers.get("content-disposition")).toContain("attachment");
    const data = await exp.json();
    expect(data.piezas).toHaveLength(1);
    expect(data.versiones[0].body).toBe("Texto original");
    expect(data.archivos).toHaveLength(1);

    const t = await o.b.req("/api/act/support.create", { form: { subject: "Ayuda", body: "No veo mi pieza", return: "/app/soporte" } });
    expect(t.status).toBe(303);
    const loc = new URL(t.headers.get("location")!, BASE());
    expect(loc.searchParams.get("mail")).toBe("stored");
    const page = await (await o.b.req(loc.pathname + loc.search)).text();
    expect(page).toContain("No se envió ningún correo");
    const other = await registerVerified();
    expect(await (await other.b.req("/app/soporte")).text()).not.toContain(loc.searchParams.get("ref")!);

    const bad = await o.b.act("account.delete", { password: "incorrecta-1234", confirm: "ELIMINAR" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("bad_password");
    expect((await o.b.act("account.delete", { password: o.password, confirm: "nope" })).body.error).toBe("confirm_mismatch");
    const ok = await o.b.act("account.delete", { password: o.password, confirm: "ELIMINAR" });
    expect(ok.status).toBe(200);
    expect((await o.b.req("/app")).status).toBe(307);
    expect((await sql("select count(*)::int n from \"user\" where email = $1", [o.email]))[0].n).toBe(0);
    expect((await sql("select count(*)::int n from pieces where id = $1", [o.pieceId]))[0].n).toBe(0);
    expect((await sql("select count(*)::int n from storage_objects where status <> 'ready' and workspace_id not in (select id from workspaces)"))[0].n).toBe(0);
  });
});

describe("B13: el texto del usuario se muestra codificado (sin XSS) y B18: eventos de seguridad con correlación", () => {
  it("HTML en títulos, textos y comentarios se escapa en las pantallas del propietario y del revisor", async () => {
    const o = await registerVerified();
    const projectId = idFrom((await o.b.act("project.create", { name: "<b>Proyecto</b>" })).body.next);
    const evil = `<img src=x onerror=alert(1)><script>alert("xss")</script>`;
    const pc = await o.b.act("piece.create", { project_id: projectId, title: evil, body: evil, alt: evil, notes: evil });
    expect(pc.status).toBe(200);
    const pieceId = idFrom(pc.body.next);
    await o.b.act("piece.publish", { piece_id: pieceId });
    const l = await o.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
    expect(l.status).toBe(303);
    const token = (await (await o.b.req(`/app/proyectos/${projectId}`)).text()).match(/\/r\/([A-Za-z0-9_-]{43})/)![1];
    const c = new Browser();
    await c.req(`/r/${token}`);
    await c.review("name", { name: evil, piece_id: pieceId });
    const v1 = (await sql<{ id: string }>("select id from piece_versions where piece_id = $1", [pieceId]))[0].id;
    await c.review("comment", { piece_id: pieceId, version_id: v1, body: evil });
    for (const html of [await (await o.b.req(`/app/piezas/${pieceId}`)).text(), await (await o.b.req(`/app/proyectos/${projectId}`)).text(), await (await c.req(`/review/piezas/${pieceId}`)).text(), await (await c.req("/review")).text()]) {
      expect(html).not.toContain("<script>alert");
      expect(html).not.toContain("<img src=x");
      expect(html).not.toContain("<b>Proyecto</b>");
    }
    expect(await (await o.b.req(`/app/piezas/${pieceId}`)).text()).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("un rechazo por origen en /r/<secreto> no guarda el secreto del enlace en el registro", async () => {
    const o = await ownerWithPiece();
    const r = await new Browser().req(`/r/${o.token}`, { method: "POST", raw: "{}", origin: "https://evil.example" });
    expect(r.status).toBe(403);
    const logged = JSON.stringify(await sql("select detail from security_events where kind = 'csrf_blocked' and correlation_id = $1", [r.headers.get("x-correlation-id")]));
    expect(logged).toContain("[redactado]");
    expect(logged).not.toContain(o.token);
    expect(JSON.stringify(await sql("select kind, detail from security_events"))).not.toContain(o.token);
  });

  it("los eventos de seguridad llevan el id de correlación de la respuesta y las revocaciones quedan registradas", async () => {
    const o = await ownerWithPiece();
    const blocked = await o.b.req("/api/act/project.create", { form: { name: "x" }, origin: "https://evil.example", accept: "application/json" });
    const cid = blocked.headers.get("x-correlation-id")!;
    expect(cid).toMatch(/^[0-9a-f-]{36}$/);
    expect((await sql("select kind, user_id, ip_hash, detail from security_events where correlation_id = $1", [cid]))[0]).toMatchObject({ kind: "csrf_blocked" });
    const link = (await sql<{ id: string }>("select id from review_links where project_id = $1", [o.projectId]))[0];
    const rev = await o.b.req("/api/act/link.revoke", { form: { link_id: link.id, project_id: o.projectId }, accept: "application/json" });
    const ev = (await sql<{ correlation_id: string; ip_hash: string; detail: Record<string, string> }>("select correlation_id, ip_hash, detail from security_events where kind = 'review_link_revoked' and detail->>'link' = $1", [link.id]))[0];
    expect(ev.correlation_id).toBe(rev.headers.get("x-correlation-id"));
    expect(ev.ip_hash).toMatch(/^[0-9a-f]{16}$/); // hash, no IP en claro
    const bad = await new Browser().req("/api/auth/sign-in/email", { json: { email: "nadie@ejemplo.test", password: "mala-contrasena-1" } });
    expect((await sql("select correlation_id from security_events where kind = 'login_failed' and correlation_id = $1", [bad.headers.get("x-correlation-id")]))).toHaveLength(1);
    // ningún evento guarda secretos ni contenido privado
    const all = JSON.stringify(await sql("select kind, detail from security_events"));
    for (const secret of ["NOTA-INTERNA-E2E", "Texto original", o.token, PW_CHECK]) expect(all).not.toContain(secret);
  });
});
const PW_CHECK = "Contrasena-Larga-123";
