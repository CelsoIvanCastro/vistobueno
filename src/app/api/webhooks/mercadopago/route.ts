import { handlePaymentNotification, verifyWebhookSignature } from "@/server/billing";
import { json } from "@/server/http";
import { cidOf, clientIp, logSecurity } from "@/server/security";

// Webhook de Mercado Pago: 1) firma HMAC verificada con el SDK oficial; 2) el pago se consulta al proveedor
// (importe, moneda, vendedor, referencia, entorno, estado); 3) se aplica de forma idempotente. El cuerpo
// recibido nunca decide por sí solo. 200 solo cuando se procesó; 5xx hace que el proveedor reintente.
export async function POST(req: Request) {
  const url = new URL(req.url);
  const dataId = url.searchParams.get("data.id");
  const requestId = req.headers.get("x-request-id");
  if (!verifyWebhookSignature({ xSignature: req.headers.get("x-signature"), xRequestId: requestId, dataId })) {
    await logSecurity("webhook_bad_signature", { ip: clientIp(req.headers), correlationId: cidOf(req.headers), detail: { mp_request_id: requestId ?? "-" } });
    return json({ ok: false, error: "invalid_signature" }, 401);
  }
  let body: { type?: string } = {};
  try { body = JSON.parse(await req.text()); } catch { return json({ ok: false, error: "invalid_body" }, 400); }
  const type = body.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic");
  if (type !== "payment") return json({ ok: true, ignored: type ?? "unknown" });
  if (!dataId || !/^\d{1,20}$/.test(dataId)) return json({ ok: false, error: "invalid_data_id" }, 400);
  try {
    const r = await handlePaymentNotification(dataId, requestId);
    return json({ ok: true, outcome: r.outcome });
  } catch (e) {
    await logSecurity("webhook_error", { correlationId: cidOf(req.headers), detail: { message: String((e as Error).message).slice(0, 120) } });
    return json({ ok: false, error: "processing_failed" }, 500);
  }
}
