import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/server/auth";
import { pool } from "@/server/db";
import { assertDbEnvironment, EnvironmentError } from "@/server/dbenv";
import { json } from "@/server/http";
import { env } from "@/server/env";
import { signupOpen } from "@/server/launch";

// Autenticación (registro, sesión, recuperación, cambio de contraseña) a cargo de Better Auth;
// el límite de frecuencia, el bloqueo progresivo y los hooks viven en la configuración de auth.ts.
// Cierra en falso si la base no es del entorno de esta aplicación (ver server/dbenv.ts).
async function guarded(req: Request, method: "GET" | "POST") {
  try {
    await assertDbEnvironment(pool());
  } catch (e) {
    if (e instanceof EnvironmentError) {
      console.error("environment_guard", e.code);
      return json({ code: "SERVICE_UNAVAILABLE", message: "Servicio no disponible." }, 503);
    }
    throw e;
  }
  // Prelanzamiento: el registro está cerrado de verdad (no solo oculto en la interfaz).
  if (method === "POST" && !signupOpen() && new URL(req.url).pathname.endsWith("/sign-up/email")) {
    return json({ code: "SIGNUP_CLOSED", message: "El registro todavía no está abierto." }, 403);
  }
  // Beta gratuita: tope de cuentas totales (SIGNUP_MAX_ACCOUNTS). Solo el alta; iniciar sesión y recuperar siguen disponibles.
  const max = env().signupMax;
  if (max !== undefined && method === "POST" && new URL(req.url).pathname.endsWith("/sign-up/email")) {
    const n = Number((await pool().query('select count(*)::int n from "user"')).rows[0].n);
    if (n >= max) return json({ code: "SIGNUP_CAPACITY", message: "El cupo de la beta está completo por ahora." }, 403);
  }
  return toNextJsHandler(getAuth())[method](req);
}
export const GET = (req: Request) => guarded(req, "GET");
export const POST = (req: Request) => guarded(req, "POST");
