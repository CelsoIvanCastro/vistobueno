import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { LEGAL_VERSION } from "@/lib/limits";
import { now } from "./clock";
import { db, pool } from "./db";
import { env } from "./env";
import { enqueueMail } from "./mail";
import { cidOf, clientIp, logSecurity, sha256, hashIp } from "./security";

// Bloqueo temporal progresivo por (correo + origen): el atacante solo bloquea su propio origen,
// no la cuenta de la víctima desde otro lugar. Umbral 5 fallos; espera 1, 2, 4... hasta 60 min.
const LOCK_AFTER = 5;
const throttleKey = (email: string, ip: string) => `${sha256(email.trim().toLowerCase())}:${hashIp(ip)}`;

const RESET_MAILS_PER_HOUR = 3;

function create() {
  const e = env();
  return betterAuth({
    appName: "VistoBueno",
    baseURL: e.APP_URL,
    basePath: "/api/auth",
    secret: e.authSecret,
    database: pool(),
    trustedOrigins: [e.origin],
    logger: { level: "error" },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        // Respuesta uniforme: ni el límite por cuenta ni un fallo de encolado cambian lo que ve quien solicita.
        // El correo se ENCOLA (tarea durable con reintentos); el enlace no se escribe en ningún registro.
        try {
          const r = await enqueueMail({
            kind: "password_reset", to: user.email, userId: user.id, ttlMinutes: 60,
            subject: "Restablece tu contraseña de VistoBueno",
            text: `Para elegir una contraseña nueva abre este enlace (vence en 1 hora y sirve una sola vez):\n\n${url}\n\nSi no lo pediste, ignora este mensaje.`,
          });
          await logSecurity(r.queued ? "reset_mail" : "reset_mail_throttled", { userId: user.id });
        } catch {
          await logSecurity("mail_enqueue_failed", { userId: user.id, detail: { kind: "password_reset" } });
        }
      },
      onPasswordReset: async ({ user }) => { await logSecurity("password_reset", { userId: user.id }); },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, url }) => {
        try {
          await enqueueMail({
            kind: "verification", to: user.email, userId: user.id, ttlMinutes: 24 * 60,
            subject: "Confirma tu correo en VistoBueno",
            text: `Confirma tu correo para empezar tu prueba:\n\n${url}\n\nSi no creaste una cuenta, ignora este mensaje.`,
          });
        } catch {
          await logSecurity("mail_enqueue_failed", { userId: user.id, detail: { kind: "verification" } });
        }
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24, cookieCache: { enabled: false } },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 120,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 3600, max: 10 },
        "/request-password-reset": { window: 3600, max: 5 },
        "/forget-password": { window: 3600, max: 5 },
        "/reset-password": { window: 3600, max: 10 },
        "/send-verification-email": { window: 3600, max: 5 },
        "/verify-password": { window: 60, max: 10 },
        "/change-password": { window: 3600, max: 10 },
      },
    },
    advanced: {
      useSecureCookies: e.secureCookies,
      cookiePrefix: "vb",
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: e.secureCookies, path: "/" },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const headers = (ctx.request?.headers ?? ctx.headers ?? new Headers()) as Headers;
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path === "/sign-up/email") {
          if (body.acceptTerms !== true) throw new APIError("BAD_REQUEST", { message: "Debes aceptar los términos.", code: "TERMS_REQUIRED" });
          const email = String(body.email ?? "");
          return { context: { ...ctx, body: { ...body, name: body.name || email.split("@")[0] || "Usuario" } } };
        }
        if (ctx.path === "/change-password") {
          // Cambiar la contraseña siempre cierra las demás sesiones, aunque el cliente lo omita.
          return { context: { ...ctx, body: { ...body, revokeOtherSessions: true } } };
        }
        if (ctx.path === "/sign-in/email") {
          const row = await db.one<{ locked_until: Date | null }>(
            "select locked_until from login_throttle where key = $1",
            [throttleKey(String(body.email ?? ""), clientIp(headers))],
          );
          if (row?.locked_until && row.locked_until > now()) {
            await logSecurity("login_locked", { ip: clientIp(headers), correlationId: cidOf(headers) });
            throw new APIError("TOO_MANY_REQUESTS", { message: "Demasiados intentos. Espera unos minutos.", code: "LOGIN_LOCKED" });
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const headers = (ctx.request?.headers ?? ctx.headers ?? new Headers()) as Headers;
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const ip = clientIp(headers);
        if (ctx.path === "/sign-in/email") {
          const key = throttleKey(String(body.email ?? ""), ip);
          const returned = ctx.context.returned;
          if (returned instanceof APIError) {
            if ((returned.body as { code?: string } | undefined)?.code !== "INVALID_EMAIL_OR_PASSWORD") return;
            await logSecurity("login_failed", { ip, correlationId: cidOf(headers) });
            await db.q(
              `insert into login_throttle(key, failures, updated_at) values ($1, 1, $2)
               on conflict (key) do update set failures = login_throttle.failures + 1, updated_at = $2,
                 locked_until = case when login_throttle.failures + 1 >= $3
                   then $2::timestamptz + make_interval(mins => least(60, power(2, login_throttle.failures + 1 - $3)::int))
                   else login_throttle.locked_until end`,
              [key, now(), LOCK_AFTER],
            );
          } else {
            await db.q("delete from login_throttle where key = $1", [key]);
          }
        }
        if (ctx.path === "/change-password" && !(ctx.context.returned instanceof APIError)) {
          await logSecurity("password_changed", { ip, correlationId: cidOf(headers), detail: { other_sessions_revoked: true } });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user, ctx) => {
            // Consentimiento versionado: términos aceptados explícitamente en el registro.
            if ((ctx?.body as { acceptTerms?: boolean } | undefined)?.acceptTerms === true) {
              await db.q(
                `insert into consents(user_id, kind, version) values ($1,'terms',$2), ($1,'privacy',$2) on conflict do nothing`,
                [user.id, LEGAL_VERSION],
              );
            }
          },
        },
      },
    },
  });
}

const g = globalThis as unknown as { __vbAuth?: ReturnType<typeof create> };
export const getAuth = () => (g.__vbAuth ??= create());
