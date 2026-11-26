import { env } from "./env";

// Datos del responsable: solo desde configuración. Nunca se inventan ni se rellenan con ficticios.
export function business() {
  const e = env();
  const d = {
    legalName: e.BUSINESS_LEGAL_NAME,
    contactEmail: e.BUSINESS_CONTACT_EMAIL,
    address: e.BUSINESS_ADDRESS,
    taxId: e.BUSINESS_TAX_ID,
    taxIncludedPercent: e.BUSINESS_TAX_INCLUDED_PERCENT,
  };
  const complete = Boolean(d.legalName && d.contactEmail && d.address);
  return { ...d, complete };
}

// Apertura comercial: datos del responsable + credenciales del proveedor de pago real. Sin ello,
// en producción no se puede iniciar un cobro. En desarrollo el cobro usa el simulador local.
export function paymentsEnabled(): boolean {
  const e = env();
  if (e.paymentsProvider === "dev") return e.devToolsEnabled;
  // En producción solo se cobra en modo live: una orden de prueba nunca concede beneficios allí (ver 0004).
  if (e.prod && e.MP_MODE !== "live") return false;
  return e.mpConfigured && (!e.prod || business().complete);
}
