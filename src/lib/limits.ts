// Constantes del producto. Los límites de plan también viven en la tabla plan_limits
// (fuente que aplican los triggers); tests/db.test.ts comprueba que coinciden.
// Unidad de bytes: 1 MB = 1 048 576 bytes (MiB); 1 GB = 1 073 741 824 bytes (GiB).
export const MB = 1024 * 1024;
export const GB = 1024 * MB;

export const PLAN = {
  priceCents: 24900,
  currency: "MXN",
  accessDays: 30,
  graceDays: 30,
  paid: { projects: 5, pieces: 100, bytes: 2 * GB, versions: 20 },
  trial: { days: 7, projects: 1, pieces: 20, bytes: 100 * MB, versions: 20 },
} as const;

// Vercel limita el cuerpo de una función a 4.5 MB; el archivo se sube por el servidor,
// así que el límite es 4 MB (en lugar de 5 MB) para dejar margen al formulario.
export const UPLOAD = {
  maxBytes: 4 * MB,
  maxSide: 6000,
  maxPixels: 24_000_000,
  extensions: { "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "image/webp": ["webp"] } as Record<string, string[]>,
} as const;

export const TEXT = {
  title: 120,
  body: 5000,
  alt: 300,
  notes: 2000,
  comment: 2000,
  workspace: 80,
  projectName: 80,
  person: 60,
  subject: 120,
  ticket: 4000,
  reason: 2000,
} as const;

export const REVIEW = { linkDays: 30, sessionDays: 30, maxLinksPerProject: 10 } as const;
export const OPS = {
  abandonedUploadMinutes: 30,
  securityLogDays: 90,
  purgeNoticeDays: 7,
  // Pagos: una orden admite pagos hasta closes_at (la preferencia de Checkout Pro expira entonces); después se
  // vigila otros 7 días por pagos que se acrediten tarde y se cierra como "expired". Un caso tardío siempre se
  // puede consultar a mano desde la cuenta. Los pagos aprobados se vigilan 45 días por si hay devolución/contracargo
  // (política propia, no un plazo del proveedor).
  paymentWindowDays: 7,
  lateWatchDays: 7,
  refundWatchDays: 45,
  // Conciliación: llamadas máximas por ejecución (70 % a órdenes sin resolver, 30 % a vigilancia de devoluciones),
  // arrendamiento por worker y corte tras fallos seguidos del proveedor.
  reconcileBudget: 100,
  reconcileLeaseMinutes: 10,
  reconcileMaxConsecutiveFailures: 5,
  // Borrado de archivos y correo: reintentos acotados con espera creciente.
  deletionMaxAttempts: 12,
  deletionBatch: 100,
  inflightUploadMinutes: 15,
  mailMaxAttempts: 5,
  mailBatch: 20,
  // Envíos simultáneos por proceso: cada envío retiene UNA conexión de base de datos (coordinación con la eliminación de la
  // cuenta) hasta 10 s (tiempo máximo del proveedor). El pool tiene 10: con 3 un proveedor lento nunca deja menos de 7
  // conexiones para peticiones, login y lecturas. Quien espera turno no retiene ninguna conexión.
  mailMaxConcurrentSends: 3,
  // Tiempo máximo que el worker espera registrar un evento de diagnóstico (ya con el estado del mensaje confirmado).
  mailLogWaitMs: 3_000,
  // Registro de eventos de seguridad: el INSERT se cancela en el SERVIDOR (statement_timeout/lock_timeout locales a su transacción)
  // si no entra en este plazo; Promise.race no cancela una consulta y dejaba la conexión bloqueada bajo un bloqueo de la tabla.
  logSqlTimeoutMs: 2_000,
  logSqlLockTimeoutMs: 1_500,
  noticeMaxAttempts: 8,
} as const;
// Versión de los textos legales (borrador). Se registra al aceptar los términos.
export const LEGAL_VERSION = "2026-10-borrador-1";

const tz = "America/Mexico_City";
export const fmtDate = (d: Date | string) =>
  new Intl.DateTimeFormat("es-MX", { dateStyle: "long", timeZone: tz }).format(new Date(d));
export const fmtDateTime = (d: Date | string) =>
  new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short", timeZone: tz }).format(new Date(d));
export const fmtMoney = (cents: number, currency = "MXN") =>
  new Intl.NumberFormat("es-MX", { style: "currency", currency }).format(cents / 100) + (currency === "MXN" ? " MXN" : "");
const trim = (n: number, d: number) => Number(n.toFixed(d)).toLocaleString("es-MX");
export const fmtBytes = (n: number) =>
  n >= GB ? `${trim(n / GB, 2)} GB` : n >= MB ? `${trim(n / MB, 1)} MB` : `${Math.ceil(n / 1024)} KB`;
export const addDays = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
