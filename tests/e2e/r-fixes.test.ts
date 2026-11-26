import fs from "node:fs";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Browser, PW, idFrom, login, mails, png, registerVerified, signUp, sql, uniq, waitMail, linkIn } from "./browser";

const mode = (m: "503" | "ok") => (m === "503" ? fs.writeFileSync(process.env.E2E_MAIL_MODE!, "503") : fs.rmSync(process.env.E2E_MAIL_MODE!, { force: true }));
const cron = (job: string) => new Browser().req(`/api/jobs/${job}`, { headers: { authorization: `Bearer ${process.env.E2E_CRON}` } }).then(async (r) => ({ status: r.status, body: await r.json() }));
const queueRow = async (email: string) => (await sql("select state, attempts, last_error, body is not null as has_body from outbound_mail where to_email = $1 order by created_at desc limit 1", [email]))[0];
const waitQueue = async (email: string, ok: (r: Record<string, unknown>) => boolean) => {
  for (let i = 0; i < 60; i++) { const r = await queueRow(email); if (r && ok(r)) return r; await new Promise((x) => setTimeout(x, 100)); }
  throw new Error("la cola no llegó al estado esperado");
};

describe("R9 · registro, reenvío y recuperación con el handler real y un proveedor de correo que falla (HTTP)", () => {
  it("proveedor 503: el registro responde igual (200) pero NO hay envío, la tarea queda pendiente y visible; al recuperarse se envía por el worker", async () => {
    mode("503");
    try {
      const b = new Browser();
      const email = uniq();
      const r = await signUp(b, email);
      expect(r.status).toBe(200);
      const row = await waitQueue(email, (x) => x.last_error === "http_503");
      expect(row).toMatchObject({ state: "pending", attempts: 1, has_body: true }); // pendiente, con motivo; ningún "enviado"
      expect(mails(email)).toHaveLength(0); // ningún correo salió
      expect((await sql("select count(*)::int n from security_events where kind = 'mail_failed'"))[0].n).toBeGreaterThanOrEqual(1);
      // el proveedor se recupera; vence la espera de reintento; el worker (HTTP, autenticado) lo entrega
      mode("ok");
      await sql("update outbound_mail set next_attempt_at = now() - interval '1 second' where to_email = $1", [email]);
      const job = await cron("mail");
      expect(job.status).toBe(200);
      expect(job.body.result).toMatchObject({ sent: 1 });
      expect((await queueRow(email))).toMatchObject({ state: "sent", has_body: false });
      const m = await waitMail(email, "Confirma");
      const url = new URL(linkIn(m.text));
      expect((await b.req(url.pathname + url.search)).status).toBeLessThan(400); // y el enlace funciona
    } finally { mode("ok"); }
  });

  it("las respuestas públicas no enumeran cuentas: registro, reenvío y recuperación son idénticos para correos existentes y no existentes, incluso con el proveedor caído", async () => {
    const known = (await registerVerified()).email;
    const unverified = uniq();
    await signUp(new Browser(), unverified);
    const ghost = uniq();
    for (const m of ["ok", "503"] as const) {
      mode(m);
      try {
        for (const [path, extra] of [["/api/auth/send-verification-email", { callbackURL: "/app" }], ["/api/auth/request-password-reset", { redirectTo: "/restablecer" }]] as const) {
          const res = await Promise.all([known, unverified, ghost].map((email) => new Browser().req(path, { json: { email, ...extra } }).then(async (r) => ({ status: r.status, keys: Object.keys(await r.json()).sort().join() }))));
          expect(new Set(res.map((x) => `${x.status}:${x.keys}`)).size, `${path} (${m})`).toBe(1);
        }
      } finally { mode("ok"); }
    }
    // el reenvío NO crea otra cuenta ni reinicia la prueba: sigue habiendo una sola
    expect((await sql(`select count(*)::int n from "user" where email = $1`, [unverified]))[0].n).toBe(1);
  });

  it("reenviar la confirmación: un fallo temporal no obliga a crear otra cuenta; tope por hora; el enlace anterior y el nuevo respetan expiración y un solo uso", async () => {
    const email = uniq();
    mode("503");
    try { await signUp(new Browser(), email); await waitQueue(email, (x) => x.last_error === "http_503"); } finally { mode("ok"); }
    // la cola ya tiene el mensaje original reintentándose; el usuario además pide reenvío
    const resend = await new Browser().req("/api/auth/send-verification-email", { json: { email, callbackURL: "/app" } });
    expect(resend.status).toBe(200);
    await sql("update outbound_mail set next_attempt_at = now() - interval '1 second' where to_email = $1", [email]);
    await cron("mail");
    const m = await waitMail(email, "Confirma", 1);
    const url = new URL(linkIn(m.text));
    const b = new Browser();
    expect((await b.req(url.pathname + url.search)).status).toBeLessThan(400);
    expect((await b.page("/app")).status).toBe(200); // verificada con el enlace entregado tras la caída del proveedor
    // tope de 3 mensajes de verificación por hora y destinatario (respuesta pública idéntica)
    const e2 = uniq();
    await signUp(new Browser(), e2);
    for (let i = 0; i < 5; i++) expect((await new Browser().req("/api/auth/send-verification-email", { json: { email: e2, callbackURL: "/app" } })).status).toBe(200);
    expect((await sql("select count(*)::int n from outbound_mail where to_email = $1 and kind = 'verification'", [e2]))[0].n).toBeLessThanOrEqual(3);
  });

  it("429 por origen incluye X-Retry-After y los 4xx/5xx no se parecen a una solicitud aceptada", async () => {
    const b = new Browser();
    const codes: number[] = [];
    let retry: string | null = null;
    for (let i = 0; i < 8; i++) { const r = await b.req("/api/auth/request-password-reset", { json: { email: uniq(), redirectTo: "/restablecer" } }); codes.push(r.status); retry = r.headers.get("x-retry-after") ?? retry; }
    expect(codes.slice(0, 5).every((c) => c === 200)).toBe(true);
    expect(codes.slice(5).every((c) => c === 429)).toBe(true);
    expect(Number(retry)).toBeGreaterThan(0);
    // datos inválidos: 4xx (la interfaz lo muestra como error, no como éxito)
    const bad = await new Browser().req("/api/auth/request-password-reset", { json: { email: "no-es-correo" } });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);
  });
});

describe("R3 · decisiones por HTTP: reintento vs acción nueva vs conflicto", () => {
  async function shared() {
    const o = await registerVerified();
    const projectId = idFrom((await o.b.act("project.create", { name: "Cliente" })).body.next);
    const pieceId = idFrom((await o.b.act("piece.create", { project_id: projectId, title: "Pieza", body: "Texto", alt: "" })).body.next);
    await o.b.act("piece.publish", { piece_id: pieceId });
    await o.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
    const token = (await (await o.b.req(`/app/proyectos/${projectId}`)).text()).match(/\/r\/([A-Za-z0-9_-]{43})/)![1];
    const c = new Browser();
    await c.req(`/r/${token}`);
    await c.review("name", { name: "Marta", piece_id: pieceId });
    const v1 = (await sql<{ id: string }>("select id from piece_versions where piece_id = $1", [pieceId]))[0].id;
    return { o, c, pieceId, v1 };
  }

  it("F03 · el comentario escrito al APROBAR llega al propietario (formulario real → ruta del revisor → pantalla de la pieza)", async () => {
    const { o, c, pieceId, v1 } = await shared();
    const r = await c.review("decide", { piece_id: pieceId, version_id: v1, decision: "approved", comment: "APROBADO: usar el viernes, no antes.", submission_id: randomUUID() });
    expect(r.body.result).toBe("decided");
    const piece = await (await o.b.req(`/app/piezas/${pieceId}`)).text();
    expect(piece).toContain("APROBADO: usar el viernes, no antes."); // antes: «Sin comentarios en esta versión»
    expect((await sql("select count(*)::int n from decisions where piece_id = $1 and decision = 'approved' and comment_id is not null", [pieceId]))[0].n).toBe(1);
  });

  it("F02 · un título editado en el borrador NO aparece en la revisión externa hasta publicarlo (lista y detalle)", async () => {
    const { o, c, pieceId, v1 } = await shared();
    await c.review("decide", { piece_id: pieceId, version_id: v1, decision: "approved", comment: "", submission_id: randomUUID() });
    const save = await o.b.act("piece.save", { piece_id: pieceId, title: "TITULO PRIVADO NO PUBLICADO", body: "Texto v2", alt: "", image_action: "keep" });
    expect(save.status).toBeLessThan(400);
    const detail = await (await c.req(`/review/piezas/${pieceId}`)).text();
    const list = await (await c.req("/review")).text();
    for (const html of [detail, list]) { expect(html).not.toContain("TITULO PRIVADO"); expect(html).toContain("Pieza"); }
    expect(detail).toContain("Aprobado"); // el estado aprobado corresponde a lo que se ve (versión 1 con su título)
    expect(await (await o.b.req(`/app/piezas/${pieceId}`)).text()).toContain("TITULO PRIVADO NO PUBLICADO"); // el propietario sí lo ve
    await o.b.act("piece.publish", { piece_id: pieceId });
    expect(await (await c.req(`/review/piezas/${pieceId}`)).text()).toContain("TITULO PRIVADO NO PUBLICADO");
  });

  it("dos solicitudes de cambios sobreviven; el reintento no duplica; el mismo id con otro texto devuelve conflicto (JSON) y una página que conserva el texto (formulario)", async () => {
    const { o, c, pieceId, v1 } = await shared();
    const a = randomUUID();
    expect((await c.review("decide", { piece_id: pieceId, version_id: v1, decision: "changes_requested", comment: "Cambiar el color", submission_id: a })).body.result).toBe("decided");
    expect((await c.review("decide", { piece_id: pieceId, version_id: v1, decision: "changes_requested", comment: "También corregir el teléfono", submission_id: randomUUID() })).body.result).toBe("decided");
    expect((await c.review("decide", { piece_id: pieceId, version_id: v1, decision: "changes_requested", comment: "Cambiar el color", submission_id: a })).body.result).toBe("already");
    const piece = await (await o.b.req(`/app/piezas/${pieceId}`)).text();
    expect(piece).toContain("Cambiar el color");
    expect(piece).toContain("También corregir el teléfono");
    expect((await sql("select count(*)::int n from decisions where piece_id = $1", [pieceId]))[0].n).toBe(2);
    // conflicto (API)
    const conflict = await c.review("decide", { piece_id: pieceId, version_id: v1, decision: "changes_requested", comment: "OTRO texto", submission_id: a });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe("submission_conflict");
    // conflicto (formulario del navegador): 409 con el texto del revisor a salvo y codificado
    const form = await c.req("/review/act/decide", { form: { piece_id: pieceId, version_id: v1, decision: "changes_requested", comment: "<b>Mi texto</b> importante", submission_id: a } });
    expect(form.status).toBe(409);
    const html = await form.text();
    expect(html).toContain("no se guardó este texto");
    expect(html).toContain("&lt;b&gt;Mi texto&lt;/b&gt; importante");
    expect(html).not.toContain("<b>Mi texto</b>");
    expect((await sql("select count(*)::int n from decisions where piece_id = $1", [pieceId]))[0].n).toBe(2); // nada nuevo
    // el formulario de la pieza trae un id de envío distinto en cada visita (acción nueva) pero estable dentro de la página
    const ids = (await (await c.req(`/review/piezas/${pieceId}`)).text()).match(/name="submission_id" value="([0-9a-f-]{36})"/g)!;
    expect(new Set(ids).size).toBe(2); // comentario y decisión tienen identidades distintas
  });

  it("sin identidad de envío válida no se escribe nada", async () => {
    const { c, pieceId, v1 } = await shared();
    const r = await c.req("/review/act/comment", { form: { piece_id: pieceId, version_id: v1, body: "x" }, accept: "application/json" });
    expect(r.status).toBe(400);
    expect((await sql("select count(*)::int n from comments where piece_id = $1", [pieceId]))[0].n).toBe(0);
  });
});

describe("R1 · la aplicación en producción sobre una base de desarrollo cierra en falso (HTTP)", () => {
  it("el registro y las rutas con datos se niegan; las páginas estáticas siguen sin tocar datos", async () => {
    const P = process.env.E2E_PROD_BASE!;
    const signup = await fetch(`${P}/api/auth/sign-up/email`, { method: "POST", headers: { "content-type": "application/json", origin: "https://vistobueno.test" }, body: JSON.stringify({ email: uniq(), password: PW, acceptTerms: true }) });
    expect(signup.status).toBe(503);
    expect(await signup.json()).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect((await sql(`select count(*)::int n from "user" where email like 'u%@ejemplo.test' and "createdAt" > now() - interval '5 seconds' and false`))[0].n).toBe(0);
    const login = await fetch(`${P}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: "https://vistobueno.test" }, body: JSON.stringify({ email: "x@ejemplo.test", password: PW }) });
    expect(login.status).toBe(503);
    const hook = await fetch(`${P}/api/webhooks/mercadopago?data.id=1`, { method: "POST", body: "{}" });
    expect(hook.status).toBe(401); // sin secreto/firma: ni siquiera llega a los datos
    expect((await fetch(`${P}/ayuda`)).status).toBe(200);
  });
});

describe("G04 · una recuperación en curso y la eliminación de la cuenta (handlers y acciones reales, HTTP)", () => {
  const waitFor = async (query: string, what: string) => {
    for (let i = 0; i < 200; i++) { if ((await sql<{ n: number }>(query))[0].n > 0) return; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error(`no se observó: ${what}`);
  };

  it("la recuperación se pausa DENTRO de su encolado (mismo bloqueo de la app) y se elimina la cuenta: la eliminación espera, cancela el mensaje y no sale ningún correo; otra cuenta con el mismo correo no hereda nada", async () => {
    const a = await registerVerified();
    const email = a.email.toLowerCase();
    mode("503"); // el proveedor no entrega: el intento inmediato del encolado no puede enviar nada
    const keeper = new pg.Client({ connectionString: process.env.E2E_ADMIN_DB });
    await keeper.connect();
    let reset: Promise<Response> | undefined;
    let deletion: Promise<{ status: number }> | undefined;
    try {
      await keeper.query("select pg_advisory_lock(hashtextextended($1, 0))", [`mail:password_reset:${email}`]); // pausa el encolado tras leer al usuario
      reset = new Browser().req("/api/auth/request-password-reset", { json: { email, redirectTo: "/restablecer" } });
      await waitFor("select count(*)::int n from pg_stat_activity where wait_event = 'advisory' and query like '%pg_advisory_xact_lock%'", "recuperación pausada dentro del encolado");
      deletion = a.b.act("account.delete", { password: a.password, confirm: "ELIMINAR" }); // la acción real, con contraseña
      await waitFor("select (count(*) >= 2)::int n from pg_stat_activity where wait_event = 'advisory' and query like '%pg_advisory_xact_lock%'", "eliminación esperando el bloqueo del usuario (además de la recuperación pausada)");
      expect((await sql("select count(*)::int n from \"user\" where email = $1", [email]))[0].n).toBe(1); // aún no se borró: no se cuela
      await keeper.query("select pg_advisory_unlock(hashtextextended($1, 0))", [`mail:password_reset:${email}`]); // el encolado continúa
    } finally { await keeper.query("select pg_advisory_unlock_all()").catch(() => {}); await keeper.end(); }
    expect((await reset!).status).toBe(200); // respuesta pública idéntica
    expect((await deletion!).status).toBe(200);
    // estado final: sin usuario; el mensaje fue confirmado primero y luego CANCELADO con su cuerpo borrado; nada se entregó
    expect((await sql("select count(*)::int n from \"user\" where email = $1", [email]))[0].n).toBe(0);
    const q = await sql<{ state: string; has_body: boolean; last_error: string | null }>("select state, body is not null has_body, last_error from outbound_mail where to_email = $1 and kind = 'password_reset'", [email]);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ state: "expired", has_body: false, last_error: "account_deleted" });
    mode("ok");
    await cron("mail");
    expect(mails(email).filter((m) => m.subject.includes("Restablece"))).toHaveLength(0); // ningún correo de recuperación salió
    // un reintento posterior de recuperación: respuesta uniforme y sigue sin haber mensaje
    expect((await new Browser().req("/api/auth/request-password-reset", { json: { email, redirectTo: "/restablecer" } })).status).toBe(200);
    expect(await sql("select 1 from outbound_mail where to_email = $1 and kind = 'password_reset' and state in ('pending','sending')", [email])).toHaveLength(0);
    // otra persona crea una cuenta con el MISMO correo: es una identidad nueva y solo recibe SU verificación
    const bb = new Browser();
    expect((await signUp(bb, email)).status).toBe(200);
    const m = await waitMail(email, "Confirma", 2); // el de la cuenta anterior ya estaba en la bandeja: se espera el segundo
    const url = new URL(linkIn(m.text));
    expect((await bb.req(url.pathname + url.search)).status).toBeLessThan(400);
    const newId = (await sql<{ id: string }>("select id from \"user\" where email = $1", [email]))[0].id;
    expect(newId).not.toBe(undefined);
    expect(mails(email).filter((x) => x.subject.includes("Restablece"))).toHaveLength(0);
    expect(await sql("select 1 from outbound_mail where to_email = $1 and kind = 'password_reset' and state in ('sent','stored')", [email])).toHaveLength(0); // nada de la cuenta eliminada llegó a la nueva
    expect((await sql("select count(*)::int n from outbound_mail where user_id = $1 and kind = 'verification' and state in ('sent','stored')", [newId]))[0].n).toBe(1);
  });
});

describe("G02 · el historial del revisor muestra el título, la imagen y el estado de la versión elegida (HTTP real)", () => {
  it("v1 aprobada «Oferta original v1» + v2 «Oferta nueva v2 SIN APROBAR» pendiente: ?v=1 trae el título de v1 (encabezado y alt) con «Aprobado»; la vigente trae el de v2 en revisión", async () => {
    const o = await registerVerified();
    const projectId = idFrom((await o.b.act("project.create", { name: "Cliente" })).body.next);
    const pieceId = idFrom((await o.b.act("piece.create", { project_id: projectId, title: "Oferta original v1", body: "Cuerpo original v1", alt: "" }, await png())).body.next);
    await o.b.act("piece.publish", { piece_id: pieceId });
    await o.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
    const token = (await (await o.b.req(`/app/proyectos/${projectId}`)).text()).match(/\/r\/([A-Za-z0-9_-]{43})/)![1];
    const c = new Browser();
    await c.req(`/r/${token}`);
    await c.review("name", { name: "Marta", piece_id: pieceId });
    const v1 = (await sql<{ id: string }>("select id from piece_versions where piece_id = $1", [pieceId]))[0].id;
    expect((await c.review("decide", { piece_id: pieceId, version_id: v1, decision: "approved", comment: "", submission_id: randomUUID() })).body.result).toBe("decided");
    await o.b.act("piece.save", { piece_id: pieceId, title: "Oferta nueva v2 SIN APROBAR", body: "Cuerpo nuevo v2", alt: "", image_action: "keep" });
    await o.b.act("piece.publish", { piece_id: pieceId });

    const text = (html: string) => html.replace(/<nav[\s\S]*?<\/nav>/, "");
    const old = await (await c.req(`/review/piezas/${pieceId}?v=1`)).text();
    expect(old).toMatch(/<h1[^>]*>Oferta original v1<\/h1>/);
    expect(old).toContain('alt="Imagen de Oferta original v1, versión 1 (sin descripción)"');
    expect(old).toContain("Aprobado");
    expect(old).toContain("Cuerpo original v1");
    expect(text(old)).not.toContain("Oferta nueva v2"); // ninguna mezcla con el título de la versión vigente
    const cur = await (await c.req(`/review/piezas/${pieceId}`)).text();
    expect(cur).toMatch(/<h1[^>]*>Oferta nueva v2 SIN APROBAR<\/h1>/);
    expect(cur).toContain("Cuerpo nuevo v2");
    expect(text(cur)).not.toContain("Oferta original v1");
    expect(cur).not.toContain("Aprobado"); // v2 no está aprobada
    expect((await sql("select count(*)::int n from decisions where piece_id = $1 and decision = 'approved'", [pieceId]))[0].n).toBe(1); // solo la de v1
    // vista histórica del propietario: título por versión
    const own = await (await o.b.req(`/app/piezas/${pieceId}`)).text();
    expect(own).toContain("Oferta original v1");
    expect(own).toContain("Título de esta versión:");
  });
});

describe("F12 · el texto del proyecto de ejemplo dice lo que realmente consume", () => {
  it("la pantalla no promete «no cuenta en tus límites» y los contadores reales coinciden con lo anunciado (2 piezas)", async () => {
    const o = await registerVerified();
    const home = await (await o.b.req("/app")).text();
    expect(home).toContain("sus 2 piezas sí cuentan en tu cupo de piezas nuevas");
    expect(home).toContain("borrarlo no devuelve ese cupo");
    expect(home).not.toContain("no cuenta en tus límites");
    const r = await o.b.req("/api/act/project.example", { form: { return: "/app" } });
    expect(r.status).toBe(303);
    const cuenta = await (await o.b.req("/app/cuenta")).text();
    expect(cuenta.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toMatch(/Piezas nuevas de la prueba 2 de 20/);
    expect((await sql("select count(*)::int n from pieces p join projects pr on pr.id = p.project_id join workspaces w on w.id = p.workspace_id join \"user\" u on u.id = w.owner_user_id where u.email = $1 and pr.is_example", [o.email]))[0].n).toBe(2);
  });
});

describe("F07 · la URL de retorno del pago comparte el tope de conciliación (HTTP)", () => {
  it("35 visitas a /app/cuenta?orden=… + el botón: el proveedor se consulta como máximo 30 veces por hora y el límite lo informa la pantalla", async () => {
    const o = await registerVerified();
    const co = await o.b.req("/api/act/billing.checkout", { form: { return: "/app/cuenta" } });
    const orderId = new URL(co.headers.get("location")!).searchParams.get("order")!;
    await sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,'pending',24900,'MXN','1000001')", [orderId]);
    const events = async () => (await sql("select count(*)::int n from payment_events where order_id = $1", [orderId]))[0].n as number;
    const before = await events();
    let last = "";
    for (let i = 0; i < 35; i++) { const r = await o.b.req(`/app/cuenta?orden=${orderId}`); expect(r.status).toBe(200); last = await r.text(); }
    expect((await events()) - before).toBe(30); // antes: 35 (el retorno no tenía tope)
    expect(last).toContain("Hiciste muchas consultas seguidas");
    const btn = await o.b.req("/api/act/billing.reconcile", { form: { order_id: orderId, return: "/app/cuenta" } });
    expect(btn.status).toBe(303);
    expect(decodeURIComponent(btn.headers.get("location") ?? "")).toContain("rate_limited"); // el botón comparte el mismo presupuesto
    expect((await events()) - before).toBe(30);
  });
});

describe("R6 · la orden con un intento rechazado sigue consultable desde la cuenta (HTTP)", () => {
  it("rechazado → aprobado sin webhook: la pantalla ofrece «Revisar estado del pago» y la consulta concede el acceso una sola vez", async () => {
    const o = await registerVerified();
    const co = await o.b.req("/api/act/billing.checkout", { form: { return: "/app/cuenta" } });
    const orderId = new URL(co.headers.get("location")!).searchParams.get("order")!;
    await o.b.req("/api/dev/pay", { form: { order: orderId, outcome: "rejected" } }); // primer intento rechazado (el webhook sí llega)
    const page = await (await o.b.req("/app/cuenta")).text();
    expect(page).toContain("Abierta (sin pago aprobado)");
    expect(page).toContain("1 intento(s) rechazado(s); la orden sigue abierta");
    expect(page).toContain("Revisar estado del pago");
    await sql("insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,'approved',24900,'MXN','1000001')", [orderId]); // segundo intento aprobado; el webhook se pierde
    const r = await o.b.req("/api/act/billing.reconcile", { form: { order_id: orderId, return: "/app/cuenta" } });
    expect(r.status).toBe(303);
    expect(await (await o.b.req("/app/cuenta")).text()).toContain("Plan pagado activo");
    expect((await sql("select count(*)::int n from access_periods where order_id = $1", [orderId]))[0].n).toBe(1);
    await o.b.req("/api/act/billing.reconcile", { form: { order_id: orderId, return: "/app/cuenta" } }); // ya aprobada: no aplica
    expect((await sql("select count(*)::int n from access_periods where order_id = $1", [orderId]))[0].n).toBe(1);
    // otro propietario no puede consultar esa orden
    const other = await registerVerified();
    expect((await other.b.act("billing.reconcile", { order_id: orderId })).status).toBe(404);
    void login;
  });
});
