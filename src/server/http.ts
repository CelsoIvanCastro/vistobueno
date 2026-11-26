import { env } from "./env";
import { DomainError } from "./errors";

export type Body = {
  s(name: string): string | undefined;
  file(name: string): Promise<{ buffer: Buffer; type: string; name: string } | null>;
};

// Acepta formulario (urlencoded/multipart) o JSON; el cuerpo ya viene acotado por proxy.ts.
export async function readBody(req: Request): Promise<Body> {
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    let o: Record<string, unknown> = {};
    try { o = await req.json(); } catch { throw new DomainError("invalid_input", 400); }
    return { s: (n) => (o[n] == null ? undefined : String(o[n])), file: async () => null };
  }
  let fd: FormData;
  try { fd = await req.formData(); } catch { throw new DomainError("invalid_input", 400); }
  return {
    s: (n) => { const v = fd.get(n); return typeof v === "string" ? v : undefined; },
    async file(n) {
      const v = fd.get(n);
      if (!v || typeof v === "string" || v.size === 0) return null;
      return { buffer: Buffer.from(await v.arrayBuffer()), type: v.type, name: v.name };
    },
  };
}

// Solo rutas relativas propias (evita redirecciones abiertas).
export function safePath(v: unknown, fallback: string): string {
  if (typeof v !== "string" || !v.startsWith("/") || v.startsWith("//") || v.includes("\\") || v.length > 300) return fallback;
  return v;
}

// Redirección interna RELATIVA (misma raíz que el navegador ya usa): no depende de APP_URL ni del host visto por un proxy.
export function redirect303(path: string, params: Record<string, string> = {}, headers: [string, string][] = []): Response {
  const u = new URL(path, "http://interno.invalid");
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const h = new Headers({ Location: u.pathname + u.search, "Cache-Control": "no-store" });
  for (const [k, v] of headers) h.append(k, v);
  return new Response(null, { status: 303, headers: h });
}

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const wantsJson = (req: Request) => (req.headers.get("accept") ?? "").includes("application/json");

export function cookie(name: string, value: string, o: { path: string; maxAge: number }) {
  const secure = env().secureCookies ? "; Secure" : "";
  return `${name}=${value}; Path=${o.path}; Max-Age=${o.maxAge}; HttpOnly; SameSite=Lax${secure}`;
}
export const readCookie = (h: Headers, name: string) =>
  h.get("cookie")?.split(/;\s*/).map((p) => p.split("=")).find(([k]) => k === name)?.[1];

// Resultado uniforme de una acción: JSON para clientes de API, redirección 303 para formularios.
export function fail(req: Request, e: unknown, back: string): Response {
  const de = e instanceof DomainError ? e : null;
  if (!de) console.error("action_error", String((e as Error)?.message).slice(0, 200));
  const code = de?.code ?? "internal";
  const status = de?.status ?? 500;
  if (wantsJson(req)) return json({ ok: false, error: code, field: de?.field }, status);
  return redirect303(back, { err: de ? code : "internal", ...(de?.field ? { f: de.field } : {}) });
}
