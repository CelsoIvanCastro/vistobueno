import { MercadoPagoConfig, Payment, Preference } from "mercadopago";
import { db } from "./db";
import { env } from "./env";

// Estados normalizados del proveedor. El rango impide que un evento tardío "reviva" un pago devuelto.
export type PayStatus = "pending" | "approved" | "rejected" | "cancelled" | "refunded" | "charged_back";
export const RANK: Record<PayStatus, number> = { pending: 0, rejected: 1, cancelled: 1, approved: 2, refunded: 3, charged_back: 3 };

export type ProviderPayment = {
  id: string; status: PayStatus; amountCents: number; currency: string;
  collectorId: string; liveMode: boolean; externalReference: string | null; updatedAt: Date;
};

export interface PaymentProvider {
  createCheckout(o: { orderId: string; amountCents: number; currency: string; title: string; notificationUrl: string; backUrl: string; expiresAt: Date }): Promise<{ preferenceId: string; initPoint: string }>;
  getPayment(id: string): Promise<ProviderPayment | null>;
  findByReference(orderId: string): Promise<ProviderPayment[]>;
}

const STATUS: Record<string, PayStatus> = {
  approved: "approved", authorized: "pending", pending: "pending", in_process: "pending", in_mediation: "pending",
  rejected: "rejected", cancelled: "cancelled", refunded: "refunded", charged_back: "charged_back",
};

// ───────────── Mercado Pago (SDK oficial) ─────────────
type MpPayment = {
  id?: number; status?: string; transaction_amount?: number; currency_id?: string; collector_id?: number;
  live_mode?: boolean; external_reference?: string; date_last_updated?: string;
};
const fromMp = (p: MpPayment): ProviderPayment => ({
  id: String(p.id),
  status: STATUS[p.status ?? ""] ?? "pending",
  amountCents: Math.round((p.transaction_amount ?? 0) * 100),
  currency: p.currency_id ?? "",
  collectorId: String(p.collector_id ?? ""),
  liveMode: Boolean(p.live_mode),
  externalReference: p.external_reference ?? null,
  updatedAt: new Date(p.date_last_updated ?? Date.now()),
});

const mercadopago = (): PaymentProvider => {
  const cfg = new MercadoPagoConfig({ accessToken: env().MP_ACCESS_TOKEN!, options: { timeout: 8000 } });
  return {
    async createCheckout(o) {
      const secure = o.backUrl.startsWith("https://"); // MP exige back_urls https para auto_return
      const r = await new Preference(cfg).create({
        body: {
          items: [{ id: "acceso-30-dias", title: o.title, quantity: 1, unit_price: o.amountCents / 100, currency_id: o.currency }],
          external_reference: o.orderId,
          notification_url: o.notificationUrl.startsWith("https://") ? o.notificationUrl : undefined,
          back_urls: { success: o.backUrl, failure: o.backUrl, pending: o.backUrl },
          // La preferencia deja de aceptar pagos al cerrar la ventana de la orden (mismo plazo que closes_at).
          expires: true,
          expiration_date_from: new Date().toISOString(),
          expiration_date_to: o.expiresAt.toISOString(),
          ...(secure ? { auto_return: "approved" } : {}),
          metadata: { order_id: o.orderId },
        },
      });
      const point = env().MP_MODE === "live" ? r.init_point : (r.sandbox_init_point ?? r.init_point);
      if (!r.id || !point) throw new Error("mp_preference_invalid");
      return { preferenceId: r.id, initPoint: point };
    },
    async getPayment(id) {
      try { return fromMp((await new Payment(cfg).get({ id })) as MpPayment); } catch (e) {
        if ((e as { status?: number }).status === 404) return null;
        throw e;
      }
    },
    async findByReference(orderId) {
      const all = await collectPages(async (offset, limit) => {
        const r = await new Payment(cfg).search({ options: { external_reference: orderId, sort: "date_last_updated", criteria: "desc", limit, offset } });
        return { results: r.results ?? [], total: r.paging?.total };
      });
      return all.map((p) => fromMp(p as MpPayment));
    },
  };
};

// La búsqueda del proveedor es paginada: una sola página dejaría fuera pagos antiguos de la misma orden (p. ej. un pago
// aprobado con webhook perdido detrás de muchos intentos recientes). Se recorren todas las páginas; si se supera el tope
// no se ignora en silencio: se falla (visible, con reintento) para no cerrar una orden con información incompleta.
export async function collectPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<{ results: T[]; total?: number }>,
  o: { pageSize?: number; maxPages?: number } = {},
): Promise<T[]> {
  const limit = o.pageSize ?? 50;
  const maxPages = o.maxPages ?? 20;
  const out: T[] = [];
  for (let page = 0; page < maxPages; page++) {
    const r = await fetchPage(out.length, limit);
    out.push(...r.results);
    // Sin `total` se sigue hasta una página vacía (el proveedor puede devolver páginas más chicas que `limit`).
    if (r.results.length === 0 || (r.total !== undefined && out.length >= r.total)) return out;
  }
  throw new Error("mp_search_truncated");
}

// ───────────── Simulador local (SOLO desarrollo; jamás en producción) ─────────────
// NO es Mercado Pago: los resultados con este doble no prueban la integración real.
export const DEV_COLLECTOR = "1000001";
const devRow = (r: Record<string, unknown>): ProviderPayment => ({
  id: String(r.id), status: STATUS[String(r.status)] ?? "pending", amountCents: Number(r.amount_cents), currency: String(r.currency),
  collectorId: String(r.collector_id), liveMode: Boolean(r.live_mode), externalReference: String(r.order_id), updatedAt: new Date(r.date_last_updated as string),
});
const devProvider = (): PaymentProvider => ({
  async createCheckout(o) {
    return { preferenceId: `dev-${o.orderId}`, initPoint: `${env().APP_URL}/dev/mp/checkout?order=${o.orderId}` };
  },
  async getPayment(id) {
    if (!/^\d+$/.test(id)) return null;
    const r = await db.one("select * from dev_provider_payments where id = $1", [id]);
    return r ? devRow(r) : null;
  },
  async findByReference(orderId) {
    return (await db.q("select * from dev_provider_payments where order_id = $1 order by id", [orderId])).map(devRow);
  },
});

let cached: PaymentProvider | undefined;
export function provider(): PaymentProvider {
  const e = env();
  if (e.paymentsProvider === "dev") {
    if (!e.devToolsEnabled) throw new Error("El simulador de pagos solo puede usarse en desarrollo local");
    return (cached ??= devProvider());
  }
  if (!e.mpConfigured) throw new Error("Mercado Pago no está configurado");
  return (cached ??= mercadopago());
}
export const resetProviderForTests = () => { cached = undefined; };

export const webhookSecret = () => {
  const e = env();
  return e.MP_WEBHOOK_SECRET ?? (e.prod ? undefined : "dev-webhook-secret-local-only");
};
export const expectedCollector = () => env().MP_COLLECTOR_ID ?? (env().prod ? undefined : DEV_COLLECTOR);
