import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Comprobaciones estáticas del código fuente que respaldan filas de la matriz A/B (no sustituyen pruebas de comportamiento).
const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [path.join(dir, e.name)] : []));
const src = files("src").map((f) => ({ f, t: fs.readFileSync(f, "utf8") }));
const hits = (re: RegExp) => src.filter(({ t }) => re.test(t)).map(({ f }) => f);

describe("A05/A08/A19: sin almacenamiento de navegador, terceros ni tipografías externas", () => {
  it("el código no usa localStorage, sessionStorage, IndexedDB ni escribe cookies desde el navegador", () => {
    expect(hits(/localStorage|sessionStorage|indexedDB|document\.cookie/)).toEqual([]);
  });
  it("no carga scripts, estilos, fuentes ni imágenes de otros dominios; solo hay hosts conocidos", () => {
    expect(hits(/next\/font|fonts\.(googleapis|gstatic)|<script[^>]+src=|<link[^>]+href=["']https?:/i)).toEqual([]);
    // @font-face solo con archivos del propio origen (public/fonts); cualquier URL absoluta o de otro host falla.
    for (const { f, t } of src) for (const m of t.matchAll(/@font-face[^}]*}/g)) expect([...m[0].matchAll(/url\(["']?([^)"']+)/g)].map((u) => u[1]).filter((u) => !u.startsWith("/fonts/")), f).toEqual([]);
    // interno.invalid: base ficticia (TLD reservado, RFC 2606) solo para normalizar rutas relativas en redirect303; no se resuelve en red.
    const allowed = new Set(["www.w3.org", "api.resend.com", "localhost", "*.mercadopago.com.mx", "*.mercadopago.com", "vistobueno.test", "x.test", "api.mercadopago.com", "interno.invalid"]);
    const found = new Set<string>();
    for (const { t } of src) for (const m of t.matchAll(/https?:\/\/([a-z0-9.*-]+)/gi)) found.add(m[1].toLowerCase());
    expect([...found].filter((h) => !allowed.has(h))).toEqual([]);
  });
  it("no se expone configuración al navegador (NEXT_PUBLIC_) ni se inyecta HTML sin codificar", () => {
    expect(hits(/NEXT_PUBLIC_/)).toEqual([]);
    expect(hits(/dangerouslySetInnerHTML|innerHTML\s*=/)).toEqual([]);
  });
});

describe("A11/A12: sin reseñas, cifras ni afirmaciones sin respaldo en los textos", () => {
  const copy = src.filter(({ f }) => /app\/(page|ayuda|ejemplo|legal)|lib\/faq|components\/(faq|price|legal)/.test(f));
  it("no hay estrellas, testimonios, número de usuarios ni comparaciones de ahorro", () => {
    for (const { f, t } of copy) expect(t, f).not.toMatch(/★|⭐|testimonio|miles de (usuarios|clientes)|\+\s?\d+\s?(usuarios|clientes)|ahorra(rás)? \d+|ahorro de tiempo|el mejor|líder|número 1/i);
  });
  it("no afirma seguridad absoluta, cumplimiento total, certificaciones ni firma certificada (solo para negarla)", () => {
    for (const { f, t } of copy) expect(t, f).not.toMatch(/100 ?% seguro|totalmente seguro|cumplimiento total|cumple con (la )?(ley|lfpdppp|gdpr)|iso ?27001|soc ?2|garantizamos/i);
    const signature = copy.flatMap(({ t }) => [...t.matchAll(/firma electrónica certificada/gi)]).length;
    expect(signature).toBeGreaterThan(0);
    for (const { f, t } of copy) for (const m of t.matchAll(/.{0,40}firma electrónica certificada.{0,20}/gi)) expect(m[0], f).toMatch(/no |sin /i);
  });
});

describe("la demostración pública no toca el servidor", () => {
  it("escena, historia, cartel y escenas de la landing no llaman a rutas, formularios ni almacenamiento", () => {
    const demo = src.filter(({ f }) => /components\/(review-scene|review-scene-static|reveal|landing-parts|poster)\.tsx$|lib\/demo-story\.ts$/.test(f));
    expect(demo.map(({ f }) => path.basename(f)).sort()).toEqual(["demo-story.ts", "landing-parts.tsx", "poster.tsx", "reveal.tsx", "review-scene-static.tsx", "review-scene.tsx"]);
    for (const { f, t } of demo) expect(t, f).not.toMatch(/fetch\(|\/api\/|XMLHttpRequest|sendBeacon|<form|method=["']post|action=\{?["']\/|window\.location|document\.cookie/i);
  });
});
