import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import sharp from "sharp";

export const BASE = () => process.env.E2E_BASE!;
// Origen de red único por "navegador" (también entre archivos de prueba: la tabla de límites de frecuencia es compartida).
let ipCounter = Math.floor(Math.random() * 0xffffff);
const nextIp = () => { const c = ipCounter++ & 0xffffff; return `10.${(c >> 16) & 255}.${(c >> 8) & 255}.${(c & 255) || 1}`; };

type Cookie = { name: string; value: string; path: string; attrs: string };

// Un "navegador" con su propia jarra de cookies (respeta Path) y su propio origen de red (x-forwarded-for).
export class Browser {
  jar: Cookie[] = [];
  constructor(public base = BASE(), public ip = nextIp()) {}

  cookieHeader(p: string) {
    return this.jar.filter((c) => p.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join("; ");
  }
  cookie(name: string) { return this.jar.find((c) => c.name === name); }

  async req(p: string, o: { method?: string; json?: object; form?: Record<string, string>; fd?: FormData; origin?: string | null; headers?: Record<string, string>; accept?: string; raw?: string } = {}) {
    const method = o.method ?? (o.json || o.form || o.fd || o.raw ? "POST" : "GET");
    const headers = new Headers(o.headers);
    headers.set("x-forwarded-for", this.ip);
    if (method !== "GET" && method !== "HEAD" && o.origin !== null) headers.set("origin", o.origin ?? this.base);
    const ck = this.cookieHeader(p.split("?")[0]);
    if (ck) headers.set("cookie", ck);
    if (o.accept) headers.set("accept", o.accept);
    let body: BodyInit | undefined;
    if (o.json) { headers.set("content-type", "application/json"); body = JSON.stringify(o.json); }
    else if (o.form) { headers.set("content-type", "application/x-www-form-urlencoded"); body = new URLSearchParams(o.form).toString(); }
    else if (o.fd) body = o.fd;
    else if (o.raw) { headers.set("content-type", "application/json"); body = o.raw; }
    const res = await fetch(p.startsWith("http") ? p : this.base + p, { method, headers, body, redirect: "manual" });
    for (const sc of res.headers.getSetCookie()) {
      const [pair, ...attrs] = sc.split(/;\s*/);
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq), value = pair.slice(eq + 1);
      const pathAttr = attrs.find((a) => /^path=/i.test(a))?.slice(5) ?? "/";
      const dead = attrs.some((a) => /^max-age=0$/i.test(a)) || value === "";
      this.jar = this.jar.filter((c) => !(c.name === name && c.path === pathAttr));
      if (!dead) this.jar.push({ name, value, path: pathAttr, attrs: attrs.join("; ") });
    }
    return res;
  }

  // Sigue redirecciones (con cookies) hasta una página final.
  async page(p: string) {
    let res = await this.req(p);
    for (let i = 0; i < 6 && res.status >= 300 && res.status < 400; i++) {
      const loc = new URL(res.headers.get("location")!, this.base);
      res = await this.req(loc.pathname + loc.search);
    }
    return res;
  }

  // Acción de propietario en modo JSON. Devuelve { status, body }.
  async act(action: string, fields: Record<string, string> = {}, image?: Buffer, name = "a.png", type = "image/png") {
    let res: Response;
    if (image !== undefined || fields.__multipart) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) if (k !== "__multipart") fd.set(k, v);
      if (image) fd.set("image", new File([new Uint8Array(image)], name, { type }));
      res = await this.req(`/api/act/${action}`, { fd, accept: "application/json" });
    } else res = await this.req(`/api/act/${action}`, { form: fields, accept: "application/json" });
    let body: Record<string, unknown> = {};
    try { body = await res.json(); } catch { /* sin cuerpo */ }
    return { status: res.status, body };
  }
  // Cada envío del revisor lleva su identidad de envío; los tests de reintento la fijan explícitamente.
  async review(action: string, fields: Record<string, string>) {
    const withId = action === "name" ? fields : { submission_id: randomUUID(), ...fields };
    const res = await this.req(`/review/act/${action}`, { form: withId, accept: "application/json" });
    let body: Record<string, unknown> = {};
    try { body = await res.json(); } catch { /* sin cuerpo */ }
    return { status: res.status, body };
  }
}

export const PW = "Contrasena-Larga-123";
export const uniq = () => `u${randomUUID().slice(0, 8)}@ejemplo.test`;
export const png = (w = 64, h = 64, c = "#c85028") => sharp({ create: { width: w, height: h, channels: 3, background: c } }).png().toBuffer();

export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: process.env.E2E_ADMIN_DB });
  await c.connect();
  try { return (await c.query(text, params)).rows as T[]; } finally { await c.end(); }
}

// Correos que la app guardó en la bandeja de desarrollo (NO enviados a nadie).
export function mails(to: string) {
  const dir = process.env.E2E_OUTBOX!;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { to: string; subject: string; text: string }).filter((m) => m.to === to);
}
export async function waitMail(to: string, subjectPart: string, count = 1) {
  for (let i = 0; i < 40; i++) {
    const m = mails(to).filter((x) => x.subject.includes(subjectPart));
    if (m.length >= count) return m[m.length - 1];
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`No llegó el correo "${subjectPart}" a ${to}`);
}
export const linkIn = (text: string) => text.match(/https?:\/\/\S+/)![0];

export async function signUp(b: Browser, email: string, password = PW) {
  return b.req("/api/auth/sign-up/email", { json: { email, password, acceptTerms: true, callbackURL: "/app" } });
}
// Registro real + verificación por el enlace del correo: deja al navegador con sesión.
export async function registerVerified(email = uniq(), password = PW) {
  const b = new Browser();
  const r = await signUp(b, email, password);
  if (r.status !== 200) throw new Error(`sign-up ${r.status} ${await r.text()}`);
  const m = await waitMail(email, "Confirma");
  const url = new URL(linkIn(m.text));
  const v = await b.req(url.pathname + url.search);
  if (v.status >= 400) throw new Error(`verify ${v.status}`);
  return { b, email, password };
}
export async function login(b: Browser, email: string, password = PW) {
  return b.req("/api/auth/sign-in/email", { json: { email, password } });
}
export const idFrom = (next: unknown) => String(next).split("/").pop()!;
