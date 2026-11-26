import { NextResponse, type NextRequest } from "next/server";

// Punto único para: verificación de origen (CSRF) en toda mutación con cookies, topes de tamaño por
// endpoint, identificador de correlación y cabeceras de seguridad. Los webhooks y jobs usan su propia
// autenticación (firma / secreto), no cookies, y por eso no pasan por la verificación de origen.
const PROD = process.env.APP_ENV === "production";
// Una variable vacía (APP_URL=) cuenta como ausente, igual que en server/env.ts (con «??» una cadena vacía rompía new URL y todo respondía 500).
const APP_URL = process.env.APP_URL || "http://localhost:3000";
const APP_ORIGIN = new URL(APP_URL).origin;
const HTTPS = APP_URL.startsWith("https://");
const KB = 1024;
const UPLOAD_PATHS = new Set(["/api/act/piece.create", "/api/act/piece.save"]);
const EXEMPT = ["/api/webhooks/", "/api/jobs/"];
const PRIVATE = ["/app", "/review", "/r/", "/api/", "/restablecer", "/dev"];

const csp = [
  "default-src 'self'",
  // Next inserta scripts en línea para hidratar; sin nonce no puede evitarse 'unsafe-inline' en páginas estáticas.
  `script-src 'self' 'unsafe-inline'${PROD ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  // El cobro redirige a Mercado Pago tras un formulario propio.
  "form-action 'self' https://*.mercadopago.com.mx https://*.mercadopago.com",
  "frame-ancestors 'none'",
].join("; ");

const maxBody = (path: string) =>
  UPLOAD_PATHS.has(path) ? 4 * 1024 * KB + 256 * KB : path.startsWith("/api/webhooks/") ? 64 * KB : path.startsWith("/api/auth/") || path.startsWith("/review/act/") ? 16 * KB : 64 * KB;

// Origin propio, o (cuando el navegador manda "null" por la política de referrer, o no manda Origin)
// Sec-Fetch-Site: same-origin, que el navegador fija y ningún script puede falsificar.
function originOk(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin && origin !== "null") {
    // En producción solo vale el origen canónico (APP_URL). En desarrollo también el mismo host que usó el navegador
    // (p. ej. 127.0.0.1 además de localhost), comparando con la cabecera Host.
    if (origin === APP_ORIGIN) return true;
    if (PROD) return false;
    try { return new URL(origin).host === req.headers.get("host"); } catch { return false; }
  }
  return req.headers.get("sec-fetch-site") === "same-origin";
}

// Los secretos viajan en la ruta (/r/<secreto>): nunca se guardan en los registros.
const redact = (p: string) => p.replace(/[A-Za-z0-9_-]{32,}/g, "[redactado]");

const deny = (status: number, error: string, cid: string) =>
  NextResponse.json({ ok: false, error }, { status, headers: { "x-correlation-id": cid, "cache-control": "no-store" } });

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const cid = crypto.randomUUID();

  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    if (!EXEMPT.some((p) => path.startsWith(p)) && !originOk(req)) {
      try {
        const { logSecurity, clientIp } = await import("@/server/security");
        await logSecurity("csrf_blocked", { ip: clientIp(req.headers), correlationId: cid, detail: { path: redact(path), method: req.method, origin: req.headers.get("origin") ?? "-", site: req.headers.get("sec-fetch-site") ?? "-" } });
      } catch { /* el bloqueo no depende del registro */ }
      return deny(403, "origin", cid);
    }
    const len = req.headers.get("content-length");
    if (len !== null && Number(len) > maxBody(path)) return deny(413, "too_large", cid);
    if (len === null && req.headers.has("transfer-encoding")) return deny(411, "length_required", cid);
  }

  const fwd = new Headers(req.headers);
  fwd.set("x-correlation-id", cid); // las rutas lo leen para correlacionar sus eventos de seguridad
  const res = NextResponse.next({ request: { headers: fwd } });
  const priv = PRIVATE.some((p) => path === p || path.startsWith(p));
  res.headers.set("x-correlation-id", cid);
  res.headers.set("Content-Security-Policy", csp);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  // Nada privado viaja en Referer a otros sitios. Se usa same-origin y no no-referrer: con no-referrer los
  // navegadores mandan "Origin: null" en los POST y se pierde una señal útil de CSRF.
  // La entrada /r/<secreto> es solo una redirección (no origina ningún POST): ahí sí, sin referrer alguno.
  res.headers.set("Referrer-Policy", path.startsWith("/r/") ? "no-referrer" : priv ? "same-origin" : "strict-origin-when-cross-origin");
  if (priv) res.headers.set("Cache-Control", "no-store");
  // Fuera de producción (entorno de pruebas) nada se indexa; en producción, solo lo público (ver también robots.ts).
  if (!PROD || priv) res.headers.set("X-Robots-Tag", "noindex, nofollow");
  // HSTS solo en HTTPS de producción confirmado; sin preload ni includeSubDomains.
  if (PROD && HTTPS) res.headers.set("Strict-Transport-Security", "max-age=31536000");
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
