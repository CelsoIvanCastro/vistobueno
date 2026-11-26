import { ACTIONS } from "@/server/actions";
import { DomainError } from "@/server/errors";
import { fail, json, readBody, redirect303, safePath, wantsJson } from "@/server/http";
import { cidOf, clientIp, logSecurity, rateLimit } from "@/server/security";
import { ownerFromHeaders } from "@/server/session";

export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  const def = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!def) return json({ ok: false, error: "not_found" }, 404);
  let back = "/app";
  try {
    const owner = await ownerFromHeaders(req.headers);
    if (!owner) {
      if (wantsJson(req)) return json({ ok: false, error: "unauthorized" }, 401);
      return redirect303("/entrar");
    }
    const body = await readBody(req);
    back = safePath(body.s("return"), "/app");
    const ip = clientIp(req.headers);
    const [win, max] = def.limit ?? [60, 120];
    if (!(await rateLimit(`act:${action}:${owner.ws.id}`, win, max))) {
      await logSecurity("rate_limited", { userId: owner.user.id, ip, correlationId: cidOf(req.headers), detail: { action } });
      throw new DomainError("rate_limited", 429);
    }
    const r = await def.run({ owner, body, headers: req.headers, ip, cid: cidOf(req.headers) });
    if (wantsJson(req)) return json({ ok: true, next: r.next, ...r.params });
    if (r.redirectUrl) return new Response(null, { status: 303, headers: { Location: r.redirectUrl, "Cache-Control": "no-store" } });
    return redirect303(safePath(r.next, back), { ...(r.ok ? { ok: r.ok } : {}), ...r.params }, (r.cookies ?? []).map((c) => ["Set-Cookie", c]));
  } catch (e) {
    if ((e as { name?: string })?.name === "NEXT_REDIRECT") throw e;
    if (e instanceof DomainError && (e.code === "forbidden" || e.code === "not_found")) await logSecurity("access_denied", { ip: clientIp(req.headers), correlationId: cidOf(req.headers), detail: { action, code: e.code } });
    return fail(req, e, back);
  }
}
