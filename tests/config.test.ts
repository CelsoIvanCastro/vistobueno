import { afterEach, describe, expect, it } from "vitest";
import { paymentsEnabled } from "@/server/business";
import { setClock } from "@/server/clock";
import { env, resetEnvForTests } from "@/server/env";
import { provider, resetProviderForTests } from "@/server/payments";

const saved = { ...process.env };
const prod: Record<string, string | undefined> = {
  APP_ENV: "production", APP_URL: "https://vistobueno.test", DATABASE_URL: "postgres://u:p@h/db", BETTER_AUTH_SECRET: "x".repeat(40),
  PAYMENTS_PROVIDER: undefined, MP_MODE: "live", STORAGE_DRIVER: "supabase", SUPABASE_URL: "https://s.test", SUPABASE_SERVICE_ROLE_KEY: "k", MP_ACCESS_TOKEN: "t", MP_WEBHOOK_SECRET: "w", MP_COLLECTOR_ID: "1",
};
const set = (o: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetEnvForTests(); resetProviderForTests(); };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); resetEnvForTests(); resetProviderForTests(); });

describe("separación desarrollo / producción", () => {
  it("producción exige configuración mínima y prohíbe disco local y simulador de pagos", () => {
    set({ ...prod, DATABASE_URL: undefined });
    expect(() => env()).toThrow(/DATABASE_URL/);
    set({ ...prod, BETTER_AUTH_SECRET: "corto" });
    expect(() => env()).toThrow();
    set({ ...prod, APP_URL: "http://vistobueno.test" });
    expect(() => env()).toThrow(/https/);
    set({ ...prod, STORAGE_DRIVER: "fs" });
    expect(() => env()).toThrow(/supabase/);
    set({ ...prod, PAYMENTS_PROVIDER: "dev" });
    expect(() => env()).toThrow(/dev/);
    set(prod);
    expect(env().prod).toBe(true);
    expect(env().secureCookies).toBe(true);
  });
  it("en producción el simulador de pagos y el reloj controlado no existen", () => {
    set(prod);
    expect(() => setClock(new Date())).toThrow(/producción/);
    set({ ...prod, MP_ACCESS_TOKEN: undefined, MP_WEBHOOK_SECRET: undefined, MP_COLLECTOR_ID: undefined });
    expect(env().paymentsProvider).toBe("mercadopago"); // nunca "dev" por omisión en producción
    expect(() => provider()).toThrow(/no está configurado/);
  });
  it("el cobro real queda bloqueado hasta tener credenciales del proveedor Y datos del responsable", () => {
    set({ ...prod, BUSINESS_LEGAL_NAME: undefined, BUSINESS_CONTACT_EMAIL: undefined, BUSINESS_ADDRESS: undefined });
    expect(paymentsEnabled()).toBe(false); // credenciales sin datos comerciales
    set({ ...prod, BUSINESS_LEGAL_NAME: "Empresa de Prueba SA", BUSINESS_CONTACT_EMAIL: "contacto@ejemplo.test", BUSINESS_ADDRESS: "Calle 1" });
    expect(paymentsEnabled()).toBe(true);
    set({ ...prod, MP_WEBHOOK_SECRET: undefined, BUSINESS_LEGAL_NAME: "x", BUSINESS_CONTACT_EMAIL: "x@ejemplo.test", BUSINESS_ADDRESS: "y" });
    expect(paymentsEnabled()).toBe(false); // sin secreto de webhook no se puede verificar: no se cobra
  });
  it("desarrollo + MP_MODE=live con credenciales se rechaza al validar: ningún camino puede crear un checkout real cuyo pago no daría acceso", () => {
    const dev = { APP_ENV: "development", APP_URL: "http://localhost:3000", PAYMENTS_PROVIDER: "mercadopago", MP_ACCESS_TOKEN: "t", MP_WEBHOOK_SECRET: "w", MP_COLLECTOR_ID: "1", BUSINESS_LEGAL_NAME: undefined };
    set({ ...dev, MP_MODE: "live" });
    expect(() => env()).toThrow(/MP_MODE=live/);
    expect(() => paymentsEnabled()).toThrow(/MP_MODE=live/); // ni siquiera se puede preguntar si el cobro está habilitado
    set({ ...dev, MP_MODE: "live", PAYMENTS_PROVIDER: undefined, APP_URL: "https://preview.vistobueno.test" });
    expect(() => env()).toThrow(/MP_MODE=live/); // tampoco un preview https en modo desarrollo
    set({ ...dev, MP_MODE: "test" }); // control positivo: desarrollo con credenciales de PRUEBA sigue funcionando
    expect(env().orderEnvironment).toBe("test");
    expect(paymentsEnabled()).toBe(true);
  });
  it("en desarrollo el modo por defecto es de prueba (test) y usa el simulador local, nunca cobra", () => {
    set({ APP_ENV: "development", MP_ACCESS_TOKEN: undefined, PAYMENTS_PROVIDER: undefined });
    expect(env().MP_MODE).toBe("test");
    expect(env().paymentsProvider).toBe("dev");
  });
});

describe("variables vacías", () => {
  it("el proxy trata APP_URL vacío como ausente (antes new URL('') rompía todas las respuestas con 500)", async () => {
    const { vi } = await import("vitest");
    process.env.APP_URL = "";
    vi.resetModules();
    await expect(import("@/proxy")).resolves.toHaveProperty("proxy");
  });
  it("desarrollo con URL https remota: sin herramientas de desarrollo, y el simulador de pagos se rechaza", () => {
    set({ APP_ENV: "development", APP_URL: "https://vistobueno-pruebas.vercel.app", BETTER_AUTH_SECRET: "public-preview-test-secret-0123456789", PAYMENTS_PROVIDER: undefined, MP_MODE: "test" });
    expect(env().devToolsEnabled).toBe(false);
    set({ APP_ENV: "development", APP_URL: "https://vistobueno-pruebas.vercel.app", PAYMENTS_PROVIDER: "dev" });
    expect(() => env()).toThrow(/PAYMENTS_PROVIDER=dev/);
  });
});

describe("secreto de autenticación fuera de localhost", () => {
  it.each([undefined, "", "corto", " ".repeat(40), "dev-only-secret-never-use-in-production-0123456789"])(
    "un preview público rechaza un secreto ausente o inseguro (%j)", (secret) => {
      set({ ...prod, APP_ENV: "development", MP_MODE: "test", BETTER_AUTH_SECRET: secret });
      expect(() => env()).toThrow(/BETTER_AUTH_SECRET/);
    },
  );
  it("un preview público acepta un secreto explícito de longitud suficiente", () => {
    const secret = "public-preview-test-secret-0123456789";
    set({ ...prod, APP_ENV: "development", MP_MODE: "test", BETTER_AUTH_SECRET: secret });
    expect(env().authSecret).toBe(secret);
    expect(env().devToolsEnabled).toBe(false);
  });
  it("producción también rechaza que se configure explícitamente el secreto local", () => {
    set({ ...prod, BETTER_AUTH_SECRET: "dev-only-secret-never-use-in-production-0123456789" });
    expect(() => env()).toThrow(/BETTER_AUTH_SECRET/);
  });
  it.each(["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"])(
    "desarrollo local conserva el inicio sin secreto configurado: %s", (url) => {
      set({ ...prod, APP_ENV: "development", APP_URL: url, MP_MODE: "test", BETTER_AUTH_SECRET: undefined });
      expect(env().authSecret).toBe("dev-only-secret-never-use-in-production-0123456789");
      expect(env().devToolsEnabled).toBe(true);
    },
  );
});
