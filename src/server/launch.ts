import { paymentsEnabled } from "./business";
import { env } from "./env";

// Estado público del servicio, derivado de la configuración real (nada se «anuncia» que no funcione):
//  · "test":      APP_ENV distinto de production → entorno de pruebas (datos ficticios, pagos de prueba, sin indexar).
//  · "prelaunch": producción donde el cobro aún no está habilitado (credenciales live o datos del responsable pendientes):
//                 landing y ejemplo públicos; registro y compra cerrados.
//  · "open":      producción con cobro habilitado (live + datos del responsable completos) Y operación lista (ver opsReady).
export type LaunchState = "open" | "test" | "prelaunch";
// Operación lista para clientes REALES: correo transaccional configurado con un remitente que no sea el de pruebas de Resend
// (onboarding@resend.dev solo entrega a la cuenta propietaria), sin lista de destinatarios restringida y con jobs autenticados.
// No demuestra por sí sola que el correo llegue: eso se comprueba con el recorrido real; esto evita abrir con una configuración
// que sabemos incompleta.
export function opsReady(): boolean {
  const e = env();
  return e.mailConfigured && !/@resend\.dev>?\s*$/i.test(e.MAIL_FROM ?? "") && !e.mailAllow && Boolean(e.CRON_SECRET);
}
export function launchState(): LaunchState {
  if (!env().prod) return "test";
  return paymentsEnabled() && opsReady() ? "open" : "prelaunch";
}
export const signupOpen = () => launchState() !== "prelaunch";
// Solo la producción se indexa; un entorno de pruebas nunca (noindex no sustituye a la autenticación).
export const indexable = () => env().prod;
// Origen canónico público (el de APP_URL).
export const siteOrigin = () => env().origin;
