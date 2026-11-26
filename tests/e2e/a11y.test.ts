import { describe, expect, it } from "vitest";
import { Browser, idFrom, png, registerVerified } from "./browser";

// Comprobación estructural (HTML servido): idioma, un solo h1, landmarks, enlace de salto, alt en imágenes,
// etiquetas en campos, ids únicos y tablas con título. NO sustituye una prueba con lector de pantalla.
function check(html: string, where: string) {
  const errs: string[] = [];
  if (!/<html[^>]*lang="es-MX"/.test(html)) errs.push("sin lang es-MX");
  if ((html.match(/<h1[\s>]/g) ?? []).length !== 1) errs.push("h1 != 1");
  if (!/<main[\s>]/.test(html)) errs.push("sin main");
  if (!/href="#contenido"/.test(html)) errs.push("sin enlace de salto");
  for (const m of html.matchAll(/<img\b[^>]*>/g)) if (!/\balt="/.test(m[0])) errs.push("img sin alt");
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  for (const id of ids) if (ids.filter((x) => x === id).length > 1) { errs.push(`id duplicado ${id}`); break; }
  for (const m of html.matchAll(/<(input|textarea|select)\b([^>]*)>/g)) {
    const a = m[2];
    if (/type="(hidden|submit)"/.test(a)) continue;
    const id = a.match(/\sid="([^"]+)"/)?.[1];
    const labelled = /aria-label="[^"]+"/.test(a) || (id && new RegExp(`<label[^>]*for="${id}"`).test(html)) || /type="radio"|type="checkbox"/.test(a);
    if (!labelled) errs.push(`campo sin etiqueta: ${a.slice(0, 60)}`);
  }
  for (const m of html.matchAll(/<table\b[\s\S]*?<\/table>/g)) if (!/<caption/.test(m[0])) errs.push("tabla sin caption");
  for (const m of html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) if (!m[1].replace(/<[^>]+>/g, "").trim() && !/aria-label=/.test(m[0])) errs.push("botón sin nombre");
  expect(errs, where).toEqual([]);
}

describe("accesibilidad estructural de las pantallas", () => {
  it("públicas, de propietario y de revisor", async () => {
    const o = await registerVerified();
    const projectId = idFrom((await o.b.act("project.create", { name: "Cliente" })).body.next);
    const pieceId = idFrom((await o.b.act("piece.create", { project_id: projectId, title: "Pieza", body: "Texto", alt: "Descripción" }, await png())).body.next);
    await o.b.act("piece.publish", { piece_id: pieceId });
    await o.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
    const token = (await (await o.b.req(`/app/proyectos/${projectId}`)).text()).match(/\/r\/([A-Za-z0-9_-]{43})/)![1];
    const c = new Browser();
    await c.req(`/r/${token}`);
    const anon = new Browser();
    for (const p of ["/", "/registro", "/entrar", "/recuperar", "/ejemplo", "/ejemplo?v=1", "/ayuda", "/legal/privacidad", "/legal/terminos", "/legal/reembolsos", "/legal/cookies", "/enlace-no-disponible"]) check(await (await anon.page(p)).text(), p);
    for (const p of ["/app", "/app/cuenta", "/app/soporte", `/app/proyectos/${projectId}`, `/app/piezas/${pieceId}`]) check(await (await o.b.page(p)).text(), p);
    for (const p of ["/review", `/review/piezas/${pieceId}`]) check(await (await c.page(p)).text(), p);
  });

  it("A10/A09: el precio final y la ausencia de renovación automática están junto al precio y en la pantalla de cobro", async () => {
    const landing = await (await new Browser().req("/")).text();
    expect(landing).toMatch(/249\.00/);
    expect(landing).toMatch(/No se renueva solo/);
    expect(landing).toMatch(/Sin renovación automática/);
    expect(landing).toMatch(/sin comisiones ni cargos adicionales/);
    expect(landing).toMatch(/Sin tarjeta/);
    const o = await registerVerified();
    const cuenta = await (await o.b.req("/app/cuenta")).text();
    expect(cuenta).toMatch(/249\.00/);
    expect(cuenta).toMatch(/No se renueva automáticamente/);
    expect(cuenta).toMatch(/Con este pago tu acceso llegaría hasta/);
    const co = await o.b.req("/api/act/billing.checkout", { form: { return: "/app/cuenta" } });
    const sim = await (await o.b.req(new URL(co.headers.get("location")!).pathname + new URL(co.headers.get("location")!).search)).text();
    expect(sim).toMatch(/pago único/);
    expect(sim).toMatch(/SIMULADOR LOCAL/);
  });
});

describe("A04: inventario de cookies real = el publicado en la política", () => {
  it("solo vb.session_token, vb_rv y vb_flash_link; ninguna sin HttpOnly", async () => {
    const o = await registerVerified();
    const projectId = idFrom((await o.b.act("project.create", { name: "Cliente" })).body.next);
    const pieceId = idFrom((await o.b.act("piece.create", { project_id: projectId, title: "P", body: "t", alt: "" })).body.next);
    await o.b.act("piece.publish", { piece_id: pieceId });
    await o.b.req("/api/act/link.create", { form: { project_id: projectId, return: `/app/proyectos/${projectId}` } });
    const token = (await (await o.b.req(`/app/proyectos/${projectId}`)).text()).match(/\/r\/([A-Za-z0-9_-]{43})/)![1];
    const c = new Browser();
    await c.req(`/r/${token}`);
    await c.req("/review");
    const names = [...o.b.jar, ...c.jar].map((x) => x.name).sort();
    expect(names).toEqual(["vb.session_token", "vb_flash_link", "vb_rv"].sort());
    for (const ck of [...o.b.jar, ...c.jar]) expect(ck.attrs, ck.name).toMatch(/HttpOnly/i);
    const legal = await (await new Browser().req("/legal/cookies")).text();
    for (const n of ["vb.session_token", "vb_rv", "vb_flash_link"]) expect(legal).toContain(n);
    const anon = new Browser();
    await anon.page("/"); await anon.page("/ejemplo"); await anon.page("/registro");
    expect(anon.jar).toEqual([]); // visitar el sitio público no deja ninguna cookie
  });
});
