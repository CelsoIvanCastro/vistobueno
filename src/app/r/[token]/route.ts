import { REVIEW } from "@/lib/limits";
import { cookie, redirect303 } from "@/server/http";
import { openLink } from "@/server/review";
import { cidOf, clientIp, logSecurity, rateLimit, hashIp } from "@/server/security";

// Entrada con el secreto del enlace: valida, crea una sesión restringida (cookie HttpOnly limitada a /review)
// y redirige a una URL SIN el secreto. No modifica contenido (nunca aprueba por visitar). Enlaces expirados,
// revocados, archivados o inexistentes responden igual para no revelar cuál es el caso.
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ip = clientIp(req.headers);
  if (!(await rateLimit(`rlink:${hashIp(ip)}`, 60, 40))) return redirect303("/enlace-no-disponible");
  const s = token.length === 43 ? await openLink(token) : null;
  if (!s) {
    await logSecurity("review_link_invalid", { ip, correlationId: cidOf(req.headers) });
    return redirect303("/enlace-no-disponible");
  }
  const maxAge = Math.min(REVIEW.sessionDays * 86_400, Math.max(60, Math.floor((s.expiresAt.getTime() - Date.now()) / 1000)));
  return redirect303("/review", {}, [["Set-Cookie", cookie("vb_rv", s.secret, { path: "/review", maxAge })], ["Referrer-Policy", "no-referrer"]]);
}
