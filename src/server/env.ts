import { z } from "zod";

const Schema = z.object({
  APP_ENV: z.enum(["development", "production"]).default("development"),
  APP_URL: z.url().default("http://localhost:3000"),
  DATABASE_URL: z.string().optional(),
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  STORAGE_DRIVER: z.enum(["fs", "supabase"]).default("fs"),
  STORAGE_DIR: z.string().default(".data.nosync/storage"),
  SUPABASE_URL: z.url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  SUPABASE_STORAGE_BUCKET: z.string().default("vistobueno-private"),
  MP_MODE: z.enum(["test", "live"]).default("test"),
  MP_ACCESS_TOKEN: z.string().optional(),
  MP_WEBHOOK_SECRET: z.string().optional(),
  MP_COLLECTOR_ID: z.string().optional(),
  PAYMENTS_PROVIDER: z.enum(["mercadopago", "dev"]).optional(),
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  // Solo desarrollo/pruebas: apunta el envío a un proveedor falso local. En producción se ignora y no se admite.
  MAIL_API_URL: z.url().optional(),
  // Solo ENTORNOS DE PRUEBAS: lista (separada por comas) de los únicos destinatarios a los que el transporte puede enviar.
  // Cualquier otro destino se rechaza en el transporte (no se reescribe ni se envía). En producción no existe.
  MAIL_ALLOWED_RECIPIENTS: z.string().optional(),
  // Base remota: tope de conexiones por instancia (por defecto 10) y CA en PEM para verificar TLS (por defecto, la raíz de Supabase).
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).optional(),
  // Topes de una beta sobre infraestructura GRATUITA compartida (opcionales; sin valor = sin tope): cuentas totales y bytes totales de archivos.
  SIGNUP_MAX_ACCOUNTS: z.coerce.number().int().min(1).optional(),
  STORAGE_GLOBAL_CAP_BYTES: z.coerce.number().int().min(1).optional(),
  DATABASE_SSL_CA: z.string().optional(),
  CRON_SECRET: z.string().min(16).optional(),
  PURGE_ENABLED: z.enum(["true", "false"]).default("false"),
  BUSINESS_LEGAL_NAME: z.string().optional(),
  BUSINESS_CONTACT_EMAIL: z.string().optional(),
  BUSINESS_ADDRESS: z.string().optional(),
  BUSINESS_TAX_ID: z.string().optional(),
  BUSINESS_TAX_INCLUDED_PERCENT: z.coerce.number().min(0).max(100).optional(),
});

export type Env = ReturnType<typeof load>;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LOCAL_AUTH_SECRET = "dev-only-secret-never-use-in-production-0123456789";

function load() {
  // Una variable vacía (FOO=) cuenta como ausente.
  const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== "" && v !== undefined));
  const e = Schema.parse(raw);
  const prod = e.APP_ENV === "production";
  const url = new URL(e.APP_URL);
  const localOrigin = LOCAL_HOSTS.has(url.hostname);
  // Herramientas de desarrollo (bandeja de correo, simulador de pago): solo en desarrollo Y en localhost.
  // Un preview público en modo desarrollo NO las expone (la bandeja contiene enlaces de acceso).
  const devToolsEnabled = !prod && localOrigin;
  const problems: string[] = [];
  if ((prod || !localOrigin) && (!e.BETTER_AUTH_SECRET || e.BETTER_AUTH_SECRET.trim().length < 32 || e.BETTER_AUTH_SECRET === LOCAL_AUTH_SECRET)) {
    problems.push("BETTER_AUTH_SECRET aleatorio y explícito (>= 32 caracteres, distinto del secreto local) para producción o APP_URL no local");
  }
  if (prod) {
    if (!e.DATABASE_URL) problems.push("DATABASE_URL");
    if (!e.APP_URL.startsWith("https://")) problems.push("APP_URL debe ser https en producción");
    if (e.STORAGE_DRIVER === "fs") problems.push("STORAGE_DRIVER=supabase (el disco local no es válido en producción)");
    if (e.STORAGE_DRIVER === "supabase" && (!e.SUPABASE_URL || !e.SUPABASE_SERVICE_ROLE_KEY))
      problems.push("SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY");
  }
  const mailAllow = e.MAIL_ALLOWED_RECIPIENTS?.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (e.MAIL_ALLOWED_RECIPIENTS !== undefined) {
    if (prod) problems.push("MAIL_ALLOWED_RECIPIENTS no existe en producción (bloquearía a los clientes)");
    else if (!mailAllow?.length || !mailAllow.every((x) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(x))) problems.push("MAIL_ALLOWED_RECIPIENTS debe ser una lista de correos válidos");
  }
  if (e.MAIL_API_URL && !devToolsEnabled) problems.push("MAIL_API_URL solo existe en desarrollo con APP_URL en localhost");
  if (e.PAYMENTS_PROVIDER === "dev" && !devToolsEnabled) problems.push("PAYMENTS_PROVIDER=dev solo existe en desarrollo con APP_URL en localhost");
  // Una base de desarrollo solo reconoce beneficios de órdenes de prueba (0004): iniciar un checkout live ahí cobraría
  // un pago real que luego no concedería acceso. Por eso live solo existe con APP_ENV=production.
  if (!prod && e.MP_MODE === "live") problems.push("MP_MODE=live solo existe con APP_ENV=production (en desarrollo use MP_MODE=test)");
  if (problems.length) throw new Error(`Configuración incompleta o incompatible: ${problems.join(", ")}`);
  const provider = e.PAYMENTS_PROVIDER ?? (e.MP_ACCESS_TOKEN ? "mercadopago" : devToolsEnabled ? "dev" : "mercadopago");
  return {
    ...e,
    prod,
    devToolsEnabled,
    // Cookies Secure siempre que el origen sea HTTPS (también en un preview HTTPS); HSTS sigue siendo solo de producción.
    secureCookies: e.APP_URL.startsWith("https://"),
    databaseUrl: e.DATABASE_URL ?? "postgres://vb_app:vb_app_dev@localhost:54329/vistobueno",
    // El valor fijo solo existe en desarrollo con origen local; también los previews públicos exigen uno explícito.
    authSecret: e.BETTER_AUTH_SECRET ?? LOCAL_AUTH_SECRET,
    paymentsProvider: provider as "mercadopago" | "dev",
    // Modo de las órdenes que ESTA configuración crea y acepta: el simulador siempre es "test".
    orderEnvironment: (provider === "dev" ? "test" : e.MP_MODE) as "test" | "live",
    // Pagos reales posibles solo con credenciales completas del proveedor.
    mpConfigured: Boolean(e.MP_ACCESS_TOKEN && e.MP_WEBHOOK_SECRET && e.MP_COLLECTOR_ID),
    mailConfigured: Boolean(e.RESEND_API_KEY && e.MAIL_FROM),
    mailAllow: mailAllow?.length ? mailAllow : undefined,
    dbPoolMax: e.DB_POOL_MAX ?? 10,
    signupMax: e.SIGNUP_MAX_ACCOUNTS,
    storageCap: e.STORAGE_GLOBAL_CAP_BYTES,
    origin: url.origin,
    // Entorno que esta aplicación exige a la base de datos (ver server/dbenv.ts).
    dbKind: (prod ? "production" : "development") as "production" | "development",
  };
}

let cached: Env | undefined;
export const env = (): Env => (cached ??= load());
export const resetEnvForTests = () => { cached = undefined; };
