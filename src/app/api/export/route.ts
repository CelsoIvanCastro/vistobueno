import { exportWorkspace } from "@/server/account";
import { env } from "@/server/env";
import { json } from "@/server/http";
import { ownerFromHeaders } from "@/server/session";
import { rateLimit } from "@/server/security";

// Exportación legible (JSON) del espacio del propietario. Disponible también con el acceso vencido.
export async function GET(req: Request) {
  const owner = await ownerFromHeaders(req.headers);
  if (!owner) return json({ ok: false, error: "unauthorized" }, 401);
  if (!(await rateLimit(`export:${owner.ws.id}`, 3600, 20))) return json({ ok: false, error: "rate_limited" }, 429);
  const data = await exportWorkspace(owner.ws, env().origin);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="vistobueno-exportacion-${new Date().toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
