import { DomainError } from "@/server/errors";
import { fail, json, readBody, readCookie, redirect303, wantsJson } from "@/server/http";
import { cidOf, clientIp, logSecurity, rateLimit } from "@/server/security";
import { reviewerComment, reviewerContext, reviewerDecide, setReviewerName } from "@/server/review";
import { uuid } from "@/server/validate";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Un id de envío reutilizado con OTRO contenido no se acepta en silencio ni se pierde el texto: se responde con una
// página que lo conserva (codificado) para copiarlo y reenviarlo como envío nuevo.
function conflictPage(text: string, back: string) {
  const html = `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Envío no guardado · VistoBueno</title></head>
<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#1b1a17">
<h1>Este texto no se guardó</h1>
<p role="alert">Ese envío ya se había registrado antes con otro contenido, por eso <strong>no se guardó este texto</strong>. Cópialo, vuelve a la pieza y envíalo de nuevo.</p>
<label for="t"><strong>Tu texto</strong></label><br>
<textarea id="t" readonly rows="8" style="width:100%;font:inherit;padding:.5rem">${esc(text)}</textarea>
<p><a href="${esc(back)}">Volver a la pieza</a></p></body></html>`;
  return new Response(html, { status: 409, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

// Operaciones del revisor externo. El permiso (sesión + enlace vigente + proyecto activo + acceso del propietario) se
// comprueba en CADA petición y otra vez DENTRO de la transacción que escribe. Aprobar y solicitar cambios son POST
// explícitos con identidad de envío, nunca GET.
export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  let back = "/review";
  let draft = "";
  try {
    const ctx = await reviewerContext(readCookie(req.headers, "vb_rv"));
    if (!ctx) {
      await logSecurity("review_denied", { ip: clientIp(req.headers), correlationId: cidOf(req.headers), detail: { action } });
      return wantsJson(req) ? json({ ok: false, error: "link_invalid" }, 401) : redirect303("/enlace-no-disponible");
    }
    if (!(await rateLimit(`rv:${ctx.sessionId}`, 60, 60))) throw new DomainError("rate_limited", 429);
    const body = await readBody(req);
    const pid = body.s("piece_id");
    if (pid) back = `/review/piezas/${uuid(pid)}`;
    draft = body.s("body") ?? body.s("comment") ?? "";
    let ok: string;
    if (action === "name") {
      await setReviewerName(ctx, body.s("name"));
      ok = "name_saved";
    } else if (action === "comment") {
      const r = await reviewerComment(ctx, uuid(pid), uuid(body.s("version_id")), body.s("body"), body.s("submission_id"));
      ok = r.outcome === "recorded" ? "commented_review" : "already";
    } else if (action === "decide") {
      const r = await reviewerDecide(ctx, uuid(pid), uuid(body.s("version_id")), body.s("decision"), body.s("comment"), body.s("submission_id"));
      ok = r.outcome === "recorded" ? "decided" : "already";
    } else {
      return json({ ok: false, error: "not_found" }, 404);
    }
    if (wantsJson(req)) return json({ ok: true, result: ok });
    return redirect303(back, { ok });
  } catch (e) {
    if (e instanceof DomainError && e.code === "submission_conflict" && !wantsJson(req)) return conflictPage(draft, back);
    return fail(req, e, back);
  }
}
