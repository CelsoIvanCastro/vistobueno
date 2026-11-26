import { db } from "@/server/db";
import { devSendWebhook, devSetPayment } from "@/server/devpay";
import { env } from "@/server/env";
import { json, readBody, redirect303 } from "@/server/http";
import type { PayStatus } from "@/server/payments";
import { ownerFromHeaders } from "@/server/session";
import { uuid } from "@/server/validate";

// SOLO DESARROLLO (simulador local, no es Mercado Pago). En producción no existe.
export async function POST(req: Request) {
  if (!env().devToolsEnabled || env().paymentsProvider !== "dev") return json({ ok: false, error: "not_found" }, 404);
  const owner = await ownerFromHeaders(req.headers);
  if (!owner) return redirect303("/entrar");
  const body = await readBody(req);
  const orderId = uuid(body.s("order"));
  const own = await db.one("select 1 from orders where id = $1 and workspace_id = $2", [orderId, owner.ws.id]);
  if (!own) return json({ ok: false, error: "not_found" }, 404);
  const outcome = body.s("outcome") as PayStatus;
  if (!["approved", "pending", "rejected", "refunded", "charged_back"].includes(outcome)) return json({ ok: false, error: "invalid" }, 400);
  const pid = body.s("payment");
  const id = await devSetPayment(orderId, outcome, pid && /^\d+$/.test(pid) ? pid : undefined);
  const status = await devSendWebhook(id);
  return redirect303("/app/cuenta", { orden: orderId, sim: String(status) });
}
