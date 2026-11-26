// Recorrido de humo contra una URL real de PRUEBAS (por HTTP, como lo haría un navegador): salud, cabeceras y cookies,
// rutas de desarrollo cerradas, propietarios A y B, revisor en sesión aparte, imágenes JPEG/PNG/WebP en el almacenamiento
// externo, aislamiento cruzado, versiones obsoletas, enlace revocado/expirado, acceso vencido, exportación y eliminación.
//
// SOLO entornos de pruebas: se niega a correr si la base no está declarada «development». Crea identidades FICTICIAS
// (@ejemplo.test) y las verifica con un mecanismo de prueba explícito (UPDATE con el rol propietario); el transporte de
// correo del entorno deniega destinos ajenos, y aquí se comprueba que los correos de estos usuarios NO salen.
// No imprime secretos: los enlaces del revisor se redactan.
//
// Uso (los valores salen del gestor privado, nunca de argumentos):
//   SMOKE_BASE=https://… MIGRATE_DATABASE_URL=… SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… [SUPABASE_ANON_KEY=…] [CRON_SECRET=…] npx tsx scripts/smoke-remote.ts
import { randomUUID } from "node:crypto";
import pg from "pg";
import sharp from "sharp";
import { pgConfig } from "../src/server/db-ssl";
import { Browser, PW, idFrom } from "../tests/e2e/browser";

const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Falta ${k}`); process.exit(2); } return v; };
const BASE = need("SMOKE_BASE").replace(/\/$/, "");
const SB = need("SUPABASE_URL"), KEY = need("SUPABASE_SERVICE_ROLE_KEY"), BUCKET = process.env.SUPABASE_STORAGE_BUCKET ?? "vistobueno-private";
const https = BASE.startsWith("https://");

const results: Array<[boolean, string]> = [];
const check = (ok: boolean, what: string, extra = "") => { results.push([ok, what]); console.log(`${ok ? "✓" : "✗"} ${what}${!ok && extra ? ` — ${extra}` : ""}`); };
const redact = (s: string) => s.replace(/[A-Za-z0-9_-]{30,}/g, "[…]");

async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const c = new pg.Client(pgConfig(need("MIGRATE_DATABASE_URL")));
  await c.connect();
  try { return (await c.query(text, params)).rows as T[]; } finally { await c.end(); }
}
const sbList = async () => {
  const r = await fetch(`${SB}/storage/v1/object/list/${BUCKET}`, { method: "POST", headers: { Authorization: `Bearer ${KEY}`, apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify({ prefix: "", limit: 1000 }) });
  return (await r.json()) as Array<{ name: string; id: string | null }>;
};
const sbCount = async () => { // el listado raíz devuelve carpetas (id null): se cuenta recursivamente un nivel
  const top = await sbList(); let n = 0;
  for (const e of top) {
    if (e.id) { n++; continue; }
    const r = await fetch(`${SB}/storage/v1/object/list/${BUCKET}`, { method: "POST", headers: { Authorization: `Bearer ${KEY}`, apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify({ prefix: e.name, limit: 1000 }) });
    n += ((await r.json()) as unknown[]).length;
  }
  return n;
};
const cron = (name: string) => fetch(`${BASE}/api/jobs/${name}`, { headers: { Authorization: `Bearer ${need("CRON_SECRET")}` } });
const until = async (f: () => Promise<boolean>, ms = 20_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 500)); } return false; };

async function fixture(label: string) {
  const email = `smoke-${label}-${randomUUID().slice(0, 8)}@ejemplo.test`;
  const b = new Browser(BASE);
  const r = await b.req("/api/auth/sign-up/email", { json: { email, password: PW, acceptTerms: true, callbackURL: "/app" } });
  if (r.status !== 200) throw new Error(`sign-up ${label}: ${r.status}`);
  await sql(`update "user" set "emailVerified" = true where email = $1`, [email]); // verificación de PRUEBA, explícita (no se debilita la real)
  const l = await b.req("/api/auth/sign-in/email", { json: { email, password: PW } });
  if (l.status !== 200) throw new Error(`sign-in ${label}: ${l.status}`);
  return { b, email };
}

async function cleanup(emails: string[]) {
  for (const email of emails) {
    const br = new Browser(BASE);
    const l = await br.req("/api/auth/sign-in/email", { json: { email, password: PW } });
    if (l.status !== 200) { console.log(`✗ no se pudo entrar como fixture (${l.status})`); continue; }
    const d = await br.act("account.delete", { confirm: "ELIMINAR", password: PW });
    console.log(`${d.status === 200 ? "✓" : "✗"} fixture eliminado vía la app`);
  }
  for (let i = 0; i < 3; i++) await cron("uploads");
  const ok = await until(async () => (await sbCount()) === 0, 30_000);
  console.log(`${ok ? "✓" : "✗"} bucket vacío`);
}

async function main() {
  if (process.env.SMOKE_CLEANUP) return cleanup(process.env.SMOKE_CLEANUP.split(","));
  const kind = (await sql<{ kind: string }>("select kind from app_environment"))[0]?.kind;
  if (kind !== "development") { console.error(`La base está declarada «${kind}»: este recorrido solo corre contra bases de pruebas.`); process.exit(2); }
  console.log(`Destino: ${BASE} (${https ? "HTTPS" : "HTTP"}); base declarada ${kind}\n`);
  const anon = new Browser(BASE);

  // ── 1. Infraestructura ──
  const h = await anon.req("/api/health");
  check(h.status === 200 && (await h.json()).ok === true, "salud limitada: 200 {ok:true}");
  const ay = await anon.req("/ayuda");
  check(ay.headers.get("x-robots-tag") === "noindex, nofollow", "entorno de pruebas: X-Robots-Tag noindex, nofollow");
  check(/Disallow: \//.test(await (await anon.req("/robots.txt")).text()), "robots.txt: Disallow /");
  check(!(await (await anon.req("/sitemap.xml")).text()).includes("<url>"), "sitemap sin URLs");
  check(/frame-ancestors 'none'/.test(ay.headers.get("content-security-policy") ?? "") && ay.headers.get("x-content-type-options") === "nosniff", "CSP y nosniff presentes");
  for (const p of ["/dev/outbox", "/dev/mp/checkout?order=x"]) check((await anon.req(p)).status === 404, `${p} → 404`);
  check((await anon.req("/api/dev/pay", { json: {} })).status === 404, "POST /api/dev/pay → 404");
  check((await anon.req("/api/jobs/housekeeping")).status === 401, "jobs sin secreto → 401");
  if (https) {
    const plain = await fetch(BASE.replace("https://", "http://") + "/ayuda", { redirect: "manual" });
    check(plain.status >= 300 && plain.status < 400 && (plain.headers.get("location") ?? "").startsWith("https://"), "HTTP redirige a HTTPS");
  }

  // ── 2. Fixtures A y B ──
  const A = await fixture("a"), B = await fixture("b");
  const sess = (br: Browser) => br.jar.find((c) => /session_token/.test(c.name));
  check(!!sess(A.b) && /HttpOnly/i.test(sess(A.b)!.attrs) && /SameSite=Lax/i.test(sess(A.b)!.attrs), "cookie de sesión: HttpOnly y SameSite=Lax");
  if (https) check(/Secure/i.test(sess(A.b)!.attrs), "cookie de sesión: Secure (HTTPS)");
  const mails = await until(async () => (await sql<{ n: number }>("select count(*)::int n from outbound_mail where to_email in ($1,$2) and state = 'pending'", [A.email, B.email]))[0].n === 0);
  const sent = (await sql<{ n: number }>("select count(*)::int n from outbound_mail where to_email in ($1,$2) and state = 'sent'", [A.email, B.email]))[0].n;
  const denied = (await sql<{ n: number }>("select count(*)::int n from outbound_mail where to_email in ($1,$2) and state = 'failed' and last_error = 'recipient_not_allowed'", [A.email, B.email]))[0].n;
  check(mails && sent === 0 && denied >= 2, "correos de los fixtures: ninguno enviado; el transporte los denegó (recipient_not_allowed)", `enviados=${sent} denegados=${denied}`);

  // ── 3. Propietario A: proyecto, JPEG/PNG/WebP, publicar, enlace ──
  const pr = await A.b.act("project.create", { name: "Proyecto A (humo)" });
  check(pr.status === 200, "A crea proyecto");
  const projectId = idFrom(pr.body.next);
  const mk = (fmt: "jpeg" | "png" | "webp", c: string) => sharp({ create: { width: 400, height: 500, channels: 3, background: c } })[fmt]().toBuffer();
  const formats: Array<["jpeg" | "png" | "webp", string]> = [["png", "image/png"], ["jpeg", "image/jpeg"], ["webp", "image/webp"]];
  const pieceIds: string[] = [];
  for (const [fmt, mime] of formats) {
    const r = await A.b.act("piece.create", { project_id: projectId, title: `Pieza ${fmt}`, body: `Texto ${fmt}`, alt: `Imagen ${fmt}`, notes: "NOTA-INTERNA-HUMO" }, await mk(fmt, "#c85028"), `x.${fmt}`, mime);
    check(r.status === 200, `A sube ${fmt.toUpperCase()} (${mime})`, JSON.stringify(r.body).slice(0, 120));
    if (r.status === 200) { const id = idFrom(r.body.next); pieceIds.push(id); check((await A.b.act("piece.publish", { piece_id: id })).status === 200, `A publica v1 (${fmt})`); }
  }
  const pieceId = pieceIds[0];
  const objs = await sbCount();
  check(objs >= 3, `Storage real: ${objs} objeto(s) subido(s) al bucket privado`);
  const sample = (await sql<{ storage_key: string }>("select storage_key from storage_objects limit 1"))[0]?.storage_key ?? "x";
  const anonObj = await fetch(`${SB}/storage/v1/object/public/${BUCKET}/${sample}`);
  check([400, 404].includes(anonObj.status), `bucket privado: lectura pública anónima denegada (${anonObj.status})`);
  if (process.env.SUPABASE_ANON_KEY) {
    const ak = process.env.SUPABASE_ANON_KEY;
    const rest = await fetch(`${SB}/rest/v1/projects?select=*`, { headers: { apikey: ak, Authorization: `Bearer ${ak}` } });
    const body = await rest.text();
    check(rest.status >= 400 || body === "[]", `API de datos con clave anónima: sin datos de clientes (${rest.status})`, redact(body).slice(0, 100));
  }
  const vers = await sql<{ id: string; version_no: number; image_object_id: string | null }>("select id, version_no, image_object_id from piece_versions where piece_id = $1 order by version_no", [pieceId]);
  const v1 = vers[0].id, imageId = vers[0].image_object_id!;
  check((await A.b.req(`/api/files/${imageId}`)).status === 200, "A descarga su imagen (autorizada)");
  check([401, 404].includes((await anon.req(`/api/files/${imageId}`)).status), "anónimo no descarga la imagen del propietario");

  await A.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
  const page = await (await A.b.req(`/app/proyectos/${projectId}`)).text();
  const token = page.match(/value="[^"]*\/r\/([A-Za-z0-9_-]{43})"/)?.[1];
  check(!!token, "A crea el enlace de revisión (secreto mostrado una vez)");
  if (!token) throw new Error("sin enlace");

  // ── 4. Revisor R, en sesión aparte ──
  const R = new Browser(BASE);
  const entry = await R.req(`/r/${token}`);
  check(entry.status === 303 && entry.headers.get("location") === "/review", "revisor entra por el enlace y se redirige SIN el secreto");
  const rv = R.cookie("vb_rv");
  check(!!rv && /HttpOnly/i.test(rv.attrs) && (!https || /Secure/i.test(rv.attrs)), "cookie del revisor: HttpOnly" + (https ? " y Secure" : ""));
  check((await R.req("/app")).status === 307 && (await R.req("/api/export")).status === 401, "el revisor no llega a rutas de propietario");
  const list = await (await R.req("/review")).text();
  check(list.includes("Pieza png") && !list.includes("NOTA-INTERNA-HUMO"), "el revisor ve lo publicado y no las notas internas");
  check((await R.req(`/review/file/${imageId}`)).status === 200, "revisor descarga la imagen publicada (autorizada)");
  check((await anon.req(`/review/file/${imageId}`)).status === 404, "sin sesión de revisor, la imagen devuelve 404");
  check((await R.review("comment", { piece_id: pieceId, version_id: v1, body: "x" })).body.error === "name_required", "sin nombre no se comenta");
  check((await R.review("name", { name: "Marta (revisora de prueba)", piece_id: pieceId })).status === 200, "revisor firma con su nombre");
  check((await R.review("decide", { piece_id: pieceId, version_id: v1, decision: "changes_requested", comment: "Ajusta el titular" })).status === 200, "revisor pide cambios en la v1 con comentario");

  // ── 5. v2 y aprobación ──
  const v2img = await mk("png", "#2850c8");
  const sv = await A.b.act("piece.save", { piece_id: pieceId, title: "Pieza png corregida", body: "Texto corregido", alt: "Imagen v2", image_action: "replace" }, v2img, "v2.png", "image/png");
  check(sv.status === 200, "A guarda la v2 (borrador, imagen nueva)", JSON.stringify(sv.body).slice(0, 100));
  check((await A.b.act("piece.publish", { piece_id: pieceId })).status === 200, "A publica la v2");
  const v2 = (await sql<{ id: string }>("select id from piece_versions where piece_id = $1 and version_no = 2", [pieceId]))[0].id;
  check((await R.review("decide", { piece_id: pieceId, version_id: v1, decision: "approved" })).body.error === "stale_version", "aprobar la v1 obsoleta se rechaza (stale_version)");
  check((await R.review("decide", { piece_id: pieceId, version_id: v2, decision: "approved" })).status === 200, "revisor aprueba la v2");
  const dec = await sql<{ version_no: number; decision: string }>("select v.version_no, d.decision from decisions d join piece_versions v on v.id = d.version_id where d.piece_id = $1 order by d.created_at", [pieceId]);
  check(dec.length === 2 && dec[0].version_no === 1 && dec[0].decision === "changes_requested" && dec[1].version_no === 2 && dec[1].decision === "approved", "historial: cambios en v1 y aprobación en v2, cada decisión en SU versión");
  const rpage = await (await R.req(`/review/piezas/${pieceId}`)).text();
  check(rpage.includes("Pieza png corregida") && rpage.includes("Aprobado"), "la vista del revisor muestra el título y la decisión de la versión vigente");
  const owner = await (await A.b.req(`/app/piezas/${pieceId}`)).text();
  check(owner.includes("Marta (revisora de prueba)") && owner.includes("Ajusta el titular"), "A ve el historial y el comentario del revisor");

  // ── 6. Aislamiento cruzado: B no toca lo de A ──
  const bp = await B.b.act("project.create", { name: "Proyecto B (humo)" });
  const bProject = idFrom(bp.body.next);
  const bPiece = await B.b.act("piece.create", { project_id: bProject, title: "Pieza de B", body: "solo B", alt: "" }, await mk("png", "#28c850"));
  const bPieceId = idFrom(bPiece.body.next);
  await B.b.act("piece.publish", { piece_id: bPieceId });
  const denyCodes = [403, 404, 400, 409];
  const crossActs: Array<[string, Record<string, string>]> = [
    ["piece.save", { piece_id: pieceId, title: "HACK", body: "x", alt: "", image_action: "keep" }], ["piece.publish", { piece_id: pieceId }],
    ["piece.delete", { piece_id: pieceId, project_id: bProject, confirm: "on" }], ["link.create", { project_id: projectId }], ["project.delete", { id: projectId, confirm: "on" }],
  ];
  for (const [a, f] of crossActs) { const r = await B.b.act(a, f); check(denyCodes.includes(r.status), `B no puede ${a} sobre lo de A (${r.status})`); }
  check([404, 307, 303].includes((await B.b.req(`/app/piezas/${pieceId}`)).status) && !(await (await B.b.req(`/app/piezas/${pieceId}`)).text()).includes("NOTA-INTERNA-HUMO"), "B no ve la pieza de A");
  check([401, 403, 404].includes((await B.b.req(`/api/files/${imageId}`)).status), "B no descarga archivos de A");
  const bExport = await (await B.b.req("/api/export")).text();
  check(!bExport.includes("Proyecto A (humo)") && !bExport.includes("NOTA-INTERNA-HUMO") && bExport.includes("Proyecto B (humo)"), "la exportación de B contiene solo datos de B");
  check([404, 303, 307].includes((await R.req(`/review/piezas/${bPieceId}`)).status) && !(await (await R.req(`/review/piezas/${bPieceId}`)).text()).includes("Pieza de B"), "el revisor solo accede a publicaciones de SU proyecto");

  // ── 7. Revocar y expirar el enlace ──
  const linkId = (await sql<{ id: string }>("select id from review_links where project_id = $1 order by created_at desc limit 1", [projectId]))[0].id;
  check((await A.b.act("link.revoke", { link_id: linkId, project_id: projectId })).status === 200, "A revoca el enlace");
  check((await R.req(`/review/file/${imageId}`)).status === 404 && ![200].includes((await R.req(`/review/piezas/${pieceId}`)).status), "revocar corta de inmediato la sesión y la imagen del revisor");
  await A.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
  const token2 = (await (await A.b.req(`/app/proyectos/${projectId}`)).text()).match(/value="[^"]*\/r\/([A-Za-z0-9_-]{43})"/)?.[1] ?? "";
  await sql("update review_links set expires_at = now() - interval '1 minute' where project_id = $1 and revoked_at is null", [projectId]);
  const R2 = new Browser(BASE);
  const e2 = await R2.req(`/r/${token2}`);
  check(e2.status !== 200 && !R2.cookie("vb_rv") && ![200].includes((await R2.req("/review")).status), "un enlace expirado no da acceso", String(e2.status));

  // ── 8. Acceso vencido, exportación ──
  const wsA = (await sql<{ id: string }>("select w.id from workspaces w join \"user\" u on u.id = w.owner_user_id where u.email = $1", [A.email]))[0].id;
  await sql("update access_periods set ends_at = now() - interval '40 days', starts_at = now() - interval '60 days' where workspace_id = $1", [wsA]);
  const blocked = await A.b.act("project.create", { name: "No debería crearse" });
  check(blocked.status >= 400, "con el acceso vencido, A no puede crear", String(blocked.status));
  const exp = await A.b.req("/api/export");
  check(exp.status === 200 && (await exp.text()).includes("Proyecto A (humo)"), "con el acceso vencido, A aún puede exportar sus datos");
  await sql("update access_periods set ends_at = now() + interval '5 days', starts_at = now() - interval '2 days' where workspace_id = $1", [wsA]);

  // ── 9. Eliminación de cuentas y limpieza del almacenamiento ──
  if (process.env.SMOKE_KEEP) { // conserva los datos ficticios (p. ej. para probar respaldo/restauración); luego: SMOKE_CLEANUP=a,b
    console.log(`\nSMOKE_KEEP: se conservan los fixtures ${A.email}, ${B.email}`);
    const bad = results.filter(([ok]) => !ok);
    console.log(`${results.length - bad.length}/${results.length} comprobaciones correctas`);
    process.exit(bad.length ? 1 : 0);
  }
  for (const [n, f] of [["A", A], ["B", B]] as const) {
    const d = await f.b.act("account.delete", { confirm: "ELIMINAR", password: PW });
    check(d.status === 200, `${n} elimina su cuenta`, JSON.stringify(d.body).slice(0, 100));
  }
  if (process.env.CRON_SECRET) {
    for (let i = 0; i < 3; i++) await cron("uploads");
    await cron("mail");
  }
  const left = await sql<{ n: number }>("select count(*)::int n from \"user\" where email in ($1,$2)", [A.email, B.email]);
  check(left[0].n === 0, "los usuarios fixture ya no existen");
  const after = await until(async () => (await sbCount()) === 0, 30_000);
  check(after, "el bucket privado quedó vacío (objetos de los fixtures eliminados)", `quedan ${await sbCount()}`);

  const bad = results.filter(([ok]) => !ok);
  console.log(`\n${results.length - bad.length}/${results.length} comprobaciones correctas`);
  process.exit(bad.length ? 1 : 0);
}
main().catch((e) => { console.error("ERROR:", redact(String(e?.message ?? e))); process.exit(1); });
