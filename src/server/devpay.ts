import { createHmac, randomUUID } from "node:crypto";
import { db } from "./db";
import { env } from "./env";
import { DEV_COLLECTOR, webhookSecret, type PayStatus } from "./payments";

// SOLO DESARROLLO. Firma un webhook con el esquema oficial de Mercado Pago (manifest id/request-id/ts + HMAC-SHA256).
// El receptor valida la firma de verdad: no existe ningún bypass.
export function signWebhook(secret: string, dataId: string, requestId: string, ts = Date.now()) {
  const v1 = createHmac("sha256", secret).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest("hex");
  return `ts=${ts},v1=${v1}`;
}

const guard = () => { if (!env().devToolsEnabled) throw new Error("El simulador de pagos solo existe en desarrollo local"); };

export async function devSetPayment(orderId: string, status: PayStatus, existingId?: string): Promise<string> {
  guard();
  if (existingId) {
    await db.q("update dev_provider_payments set status = $2, date_last_updated = now() where id = $1", [existingId, status]);
    return existingId;
  }
  const o = await db.one<{ amount_cents: number; currency: string }>("select amount_cents, currency from orders where id = $1", [orderId]);
  const r = await db.one<{ id: string }>(
    "insert into dev_provider_payments(order_id, status, amount_cents, currency, collector_id) values ($1,$2,$3,$4,$5) returning id",
    [orderId, status, o!.amount_cents, o!.currency, DEV_COLLECTOR],
  );
  return String(r!.id);
}

// Envía el webhook firmado a nuestro propio endpoint, como lo haría el proveedor.
export async function devSendWebhook(paymentId: string) {
  guard();
  const requestId = randomUUID();
  const res = await fetch(`${env().APP_URL}/api/webhooks/mercadopago?data.id=${paymentId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": requestId, "x-signature": signWebhook(webhookSecret()!, paymentId, requestId) },
    body: JSON.stringify({ action: "payment.updated", api_version: "v1", data: { id: paymentId }, live_mode: false, type: "payment" }),
  });
  return res.status;
}
