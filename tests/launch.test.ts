import { afterAll, afterEach, describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { generateMetadata } from "@/app/layout";
import { resetEnvForTests } from "@/server/env";
import { resetProviderForTests } from "@/server/payments";
import { POST as authPost } from "@/app/api/auth/[...all]/route";
import { closePool } from "@/server/db";
import { indexable, launchState, signupOpen } from "@/server/launch";
import { PROD_ENV, newDatabase, useEnv } from "./helpers";

afterAll(closePool);

// Estado público derivado de la configuración real: nada se anuncia ni se indexa si no corresponde.
const saved = { ...process.env };
const prod: Record<string, string | undefined> = {
  APP_ENV: "production", APP_URL: "https://vistobueno.test", DATABASE_URL: "postgres://u:p@h/db", BETTER_AUTH_SECRET: "x".repeat(40),
  PAYMENTS_PROVIDER: undefined, STORAGE_DRIVER: "supabase", SUPABASE_URL: "https://s.test", SUPABASE_SERVICE_ROLE_KEY: "k",
  MP_MODE: "live", MP_ACCESS_TOKEN: "t", MP_WEBHOOK_SECRET: "w", MP_COLLECTOR_ID: "1",
  BUSINESS_LEGAL_NAME: "Empresa de Prueba SA", BUSINESS_CONTACT_EMAIL: "contacto@ejemplo.test", BUSINESS_ADDRESS: "Calle 1",
  RESEND_API_KEY: "re_no_real", MAIL_FROM: "VistoBueno <avisos@vistobueno.test>", CRON_SECRET: "cron-secreto-de-prueba-1234",
};
const set = (o: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetEnvForTests(); resetProviderForTests(); };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); resetEnvForTests(); resetProviderForTests(); });

describe("estado de lanzamiento e indexación", () => {
  it("entorno de pruebas (APP_ENV=development, incluso con URL https): no abre producción, no se indexa, sitemap vacío", () => {
    set({ ...prod, APP_ENV: "development", MP_MODE: "test", PAYMENTS_PROVIDER: undefined });
    expect(launchState()).toBe("test");
    expect(indexable()).toBe(false);
    expect(robots().rules).toMatchObject({ disallow: "/" });
    expect(sitemap()).toEqual([]);
    expect(generateMetadata().robots).toMatchObject({ index: false, follow: false });
  });

  it("producción sin cobro habilitado = prelanzamiento: registro cerrado, pero el sitio público sí se indexa", () => {
    set({ ...prod, BUSINESS_LEGAL_NAME: undefined, BUSINESS_ADDRESS: undefined });
    expect(launchState()).toBe("prelaunch");
    expect(signupOpen()).toBe(false);
    expect(indexable()).toBe(true);
  });

  it("producción con credenciales live y datos del responsable = abierto; robots y sitemap con el origen canónico, sin rutas privadas", () => {
    set(prod);
    expect(launchState()).toBe("open");
    expect(signupOpen()).toBe(true);
    const r = robots();
    expect(r.sitemap).toBe("https://vistobueno.test/sitemap.xml");
    expect(JSON.stringify(r.rules)).toMatch(/\/app/);
    const urls = sitemap().map((s) => s.url);
    expect(urls).toContain("https://vistobueno.test");
    expect(urls.some((u) => /\/(app|review|r|api|dev|restablecer)(\/|$)/.test(new URL(u).pathname))).toBe(false);
    expect(generateMetadata().robots).toMatchObject({ index: true, follow: true });
  });

  it("producción con cobro habilitado pero SIN operación lista (remitente de pruebas de Resend, correo ausente, lista de destinatarios o sin CRON_SECRET) sigue en prelanzamiento", () => {
    for (const o of [
      { MAIL_FROM: "VistoBueno pruebas <onboarding@resend.dev>" }, { MAIL_FROM: undefined }, { RESEND_API_KEY: undefined }, { CRON_SECRET: undefined },
    ]) { set({ ...prod, ...o }); expect(launchState(), JSON.stringify(Object.keys(o))).toBe("prelaunch"); expect(signupOpen()).toBe(false); }
    set(prod); // control positivo
    expect(launchState()).toBe("open");
  });

  it("producción con MP_MODE=test no cobra: sigue en prelanzamiento", () => {
    set({ ...prod, MP_MODE: "test" });
    expect(launchState()).toBe("prelaunch");
  });
});

describe("prelanzamiento: el registro está cerrado en la API, no solo en la interfaz", () => {
  it("sin cobro habilitado, POST /api/auth/sign-up/email responde 403 SIGNUP_CLOSED; con cobro habilitado el cierre no se aplica", async () => {
    const db = await newDatabase("vb_prelaunch", { declare: "production" });
    const req = () => new Request("https://vistobueno.test/api/auth/sign-up/email", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://vistobueno.test" }, body: JSON.stringify({ email: "x@ejemplo.test", password: "x", name: "x" }),
    });
    let restore = await useEnv({ ...PROD_ENV, MP_MODE: "test", DATABASE_URL: db.app }); // producción sin cobro (modo prueba)
    try {
      expect(launchState()).toBe("prelaunch");
      const r = await authPost(req());
      expect(r.status).toBe(403);
      expect((await r.json()).code).toBe("SIGNUP_CLOSED");
    } finally { await restore(); }
    restore = await useEnv({ ...PROD_ENV, DATABASE_URL: db.app, RESEND_API_KEY: "re_no_real", MAIL_FROM: "VistoBueno <avisos@vistobueno.test>", CRON_SECRET: "cron-secreto-de-prueba-1234" }); // control: producción con cobro y operación listos
    try {
      expect(launchState()).toBe("open");
      expect((await authPost(req())).status).not.toBe(403); // llega a Better Auth (rechaza por datos inválidos, no por cierre)
    } finally { await restore(); }
  });
});
