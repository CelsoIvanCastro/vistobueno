// Diagnóstico de las credenciales de PRUEBA de Mercado Pago. NO imprime secretos (token, claves). No hace pagos.
// Uso: npm run mp:check   (lee .env.mercadopago.nosync: local, privado e ignorado por Git; MP_CHECK_ENV_FILE lo sustituye).
//
// QUÉ VERIFICA (etapas independientes, en orden; cada una exige la anterior):
//   1. configuración de prueba:  MP_MODE=test, MP_ACCESS_TOKEN presente y MP_COLLECTOR_ID bien formado (solo dígitos).
//   2. identidad:                GET /users/me → HTTP 200, JSON con `id` numérico y `site_id`, `tags` incluye "test_user" y el
//                                `id` coincide con MP_COLLECTOR_ID. Cualquier otra cosa (401, red, timeout, respuesta
//                                incompleta o inválida, cuenta no ficticia, vendedor distinto) DETIENE el diagnóstico.
//   3. preferencia:              solo si la etapa 2 pasó, crea una preferencia de Checkout Pro (no cobra) y exige `id` y
//                                `sandbox_init_point`. Un rechazo o una excepción es un fallo.
// QUÉ NO VERIFICA (siempre se informa así): la notificación (webhook), el pago aprobado/rechazado ni la devolución; una
//   preferencia creada NO significa que el cobro o el webhook funcionen. `validacionIntegral` es SIEMPRE false.
// CÓDIGO DE SALIDA: 0 = las etapas 1–3 pasaron (alcance limitado: identidad de prueba + preferencia); distinto de 0 = alguna
//   etapa falló o hubo un error inesperado (no se llamó a la etapa de escritura si falló una anterior). La falta de HTTPS o de
//   clave de webhook no cambia el código: se informa en `integracionCompleta:false` y `pendiente`.
import { pathToFileURL } from "node:url";
import { MercadoPagoConfig, Preference } from "mercadopago";

type Env = Record<string, string | undefined>;
type PrefBody = Parameters<InstanceType<typeof Preference>["create"]>[0]["body"];
export type Deps = {
  env: Env;
  fetchImpl: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; json: () => Promise<unknown> }>;
  createPreference: (accessToken: string, body: PrefBody) => Promise<{ id?: string; sandbox_init_point?: string }>;
};
type Stage = { ok: boolean; [k: string]: unknown };
export type MpCheckResult = { exitCode: number; report: Record<string, unknown> };

// Identificador numérico normalizado (sin espacios ni ceros a la izquierda); null si no es solo dígitos.
const normId = (v: unknown): string | null => {
  const s = typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : typeof v === "string" ? v.trim() : "";
  return /^\d{1,20}$/.test(s) ? BigInt(s).toString() : null;
};

export async function runMpCheck(d: Deps): Promise<MpCheckResult> {
  const { env } = d;
  const token = env.MP_ACCESS_TOKEN ?? "";
  const redact = (x: unknown) => String(x instanceof Error ? x.message : x).split(token || "\u0000").join("[token]").slice(0, 160);
  const stages: Record<string, Stage> = {};
  const pending: string[] = [];
  const fail = (): MpCheckResult => ({
    exitCode: 1,
    report: { alcance: "identidad de prueba + preferencia", validacionIntegral: false, integracionCompleta: false, etapas: stages, pendiente: pending },
  });

  // 1) Configuración de prueba — antes de CUALQUIER red
  const collector = normId(env.MP_COLLECTOR_ID);
  stages.configuracion = {
    ok: env.MP_MODE === "test" && token.length > 0 && collector !== null,
    MP_MODE: env.MP_MODE ?? null, MP_ACCESS_TOKEN: token ? "presente" : "FALTA", MP_COLLECTOR_ID: collector ? "bien formado" : "FALTA o inválido",
  };
  if (env.MP_MODE !== "test") stages.configuracion.motivo = "MP_MODE debe ser exactamente test (nunca se opera en live desde este diagnóstico)";
  if (!stages.configuracion.ok) return fail();
  if (!env.MP_WEBHOOK_SECRET) pending.push("MP_WEBHOOK_SECRET (se obtiene tras registrar la URL HTTPS en el panel)");
  const secure = env.APP_URL?.startsWith("https://") ?? false;
  if (!secure) pending.push("APP_URL https de pruebas controlada por el usuario");

  // 2) Identidad — GET /users/me (lectura)
  try {
    const res = await d.fetchImpl("https://api.mercadopago.com/users/me", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    if (res.status !== 200) { stages.identidad = { ok: false, motivo: `HTTP ${res.status}` }; return fail(); }
    const j = (await res.json().catch(() => null)) as { id?: unknown; site_id?: unknown; tags?: unknown } | null;
    const id = j ? normId(j.id) : null;
    if (!j || typeof j !== "object" || id === null || typeof j.site_id !== "string" || !j.site_id || !Array.isArray(j.tags) || !j.tags.every((t) => typeof t === "string")) {
      stages.identidad = { ok: false, motivo: "respuesta inválida o incompleta (se requieren id numérico, site_id y tags)" };
      return fail();
    }
    const testUser = (j.tags as string[]).includes("test_user");
    const sameSeller = id === collector;
    stages.identidad = { ok: testUser && sameSeller, http: 200, site_id: j.site_id, esUsuarioDePrueba: testUser, coincideConCollector: sameSeller };
    if (!testUser || !sameSeller) return fail();
  } catch (e) {
    stages.identidad = { ok: false, motivo: `sin respuesta válida de la API (${(e as Error)?.name === "TimeoutError" ? "timeout" : "red"})` };
    return fail();
  }

  // 3) Preferencia — SOLO tras una identidad de prueba válida (única etapa de escritura)
  try {
    const base = env.APP_URL ?? "http://localhost:3000";
    const r = await d.createPreference(token, {
      items: [{ id: "acceso-30-dias", title: "VistoBueno · diagnóstico de credenciales (no cobra)", quantity: 1, unit_price: 249, currency_id: "MXN" }],
      external_reference: `diagnostico-${Date.now()}`,
      back_urls: { success: `${base}/app/cuenta`, failure: `${base}/app/cuenta`, pending: `${base}/app/cuenta` },
      ...(secure ? { auto_return: "approved", notification_url: `${base}/api/webhooks/mercadopago` } : {}),
      expires: true, expiration_date_to: new Date(Date.now() + 3600_000).toISOString(),
    });
    const ok = typeof r?.id === "string" && r.id.length > 0 && typeof r.sandbox_init_point === "string" && r.sandbox_init_point.length > 0;
    stages.preferencia = ok ? { ok, hostSandbox: new URL(r.sandbox_init_point!).host } : { ok: false, motivo: "la respuesta no trae id y sandbox_init_point" };
    if (!ok) return fail();
  } catch (e) {
    stages.preferencia = { ok: false, motivo: `creación rechazada o fallida: ${redact(e)}` };
    return fail();
  }

  return {
    exitCode: 0,
    report: {
      alcance: "identidad de prueba + preferencia",
      validacionIntegral: false, // el webhook, el pago aprobado/rechazado y la devolución NO se comprueban aquí
      integracionCompleta: false, // este comando nunca la declara: no ejecuta webhook, pago ni devolución
      etapas: stages,
      pendiente: pending,
      noVerificado: ["notificación (webhook) firmada", "pago aprobado/rechazado procesado por Mercado Pago", "concesión del periodo", "devolución"],
    },
  };
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const file = process.env.MP_CHECK_ENV_FILE ?? ".env.mercadopago.nosync";
  try { process.loadEnvFile(file); } catch {
    console.error(JSON.stringify({ error: "no se pudo leer la configuración local privada", archivo: file.split("/").pop() }));
    process.exitCode = 1;
    return;
  }
  try {
    const res = await runMpCheck({
      env: process.env,
      fetchImpl: (url, init) => fetch(url, init),
      createPreference: (accessToken, body) => new Preference(new MercadoPagoConfig({ accessToken, options: { timeout: 15_000 } })).create({ body }),
    });
    console.log(JSON.stringify(res.report, null, 2));
    console.error(res.exitCode === 0
      ? "OK (alcance limitado): identidad de prueba y creación de preferencia. NO es una validación integral: faltan webhook, pago y devolución."
      : "FALLÓ: el diagnóstico se detuvo (ver «etapas»). No se creó ninguna preferencia si falló una etapa anterior.");
    process.exitCode = res.exitCode;
  } catch (e) {
    console.error(JSON.stringify({ error: "error inesperado en el diagnóstico", tipo: (e as Error)?.name ?? "error" }));
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
