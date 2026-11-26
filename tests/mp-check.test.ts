import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runMpCheck, type Deps } from "../scripts/mp-check";

// H02 · scripts/mp-check.ts REAL, sustituyendo solo las fronteras externas (red y SDK) por dobles: sin credenciales reales ni red.
const TOKEN = "TOKEN-FICTICIO-DE-PRUEBA-0123456789";
const ENV = { MP_MODE: "test", MP_ACCESS_TOKEN: TOKEN, MP_COLLECTOR_ID: "1234567890", APP_ENV: "development" };

type Me = { status?: number; body?: unknown; reject?: Error; invalidJson?: boolean };
function deps(me: Me, over: { env?: Record<string, string | undefined>; create?: Deps["createPreference"] } = {}) {
  const calls = { fetch: 0, create: 0 };
  const d: Deps = {
    env: { ...ENV, ...over.env },
    fetchImpl: async () => {
      calls.fetch++;
      if (me.reject) throw me.reject;
      return { status: me.status ?? 200, json: async () => { if (me.invalidJson) throw new SyntaxError("no es JSON"); return me.body; } };
    },
    createPreference: async (...a) => {
      calls.create++;
      return over.create ? over.create(...a) : { id: "pref-ficticia-1", sandbox_init_point: "https://sandbox.mercadopago.com.mx/checkout/v1/redirect?pref_id=pref-ficticia-1" };
    },
  };
  return { d, calls };
}
const goodMe = { id: 1234567890, site_id: "MLM", tags: ["test_user", "normal"] };
const stageOf = (r: Awaited<ReturnType<typeof runMpCheck>>, name: string) => (r.report.etapas as Record<string, Record<string, unknown>>)[name];

describe("H02 · mp-check: ante CUALQUIER validación fallida se detiene sin crear nada y sale distinto de cero", () => {
  it("control válido con creación exitosa simulada → 0, con el alcance comprobado y SIN declarar validación integral", async () => {
    const { d, calls } = deps({ body: goodMe });
    const r = await runMpCheck(d);
    expect(r.exitCode).toBe(0);
    expect(calls).toEqual({ fetch: 1, create: 1 });
    expect(r.report).toMatchObject({ alcance: "identidad de prueba + preferencia", validacionIntegral: false, integracionCompleta: false });
    expect(stageOf(r, "identidad")).toMatchObject({ ok: true, esUsuarioDePrueba: true, coincideConCollector: true, site_id: "MLM" });
    expect(stageOf(r, "preferencia")).toMatchObject({ ok: true, hostSandbox: "sandbox.mercadopago.com.mx" });
    expect(r.report.pendiente).toEqual(expect.arrayContaining([expect.stringContaining("MP_WEBHOOK_SECRET"), expect.stringContaining("APP_URL https")]));
    expect(r.report.noVerificado).toEqual(expect.arrayContaining([expect.stringContaining("webhook"), expect.stringContaining("devolución")]));
    expect(JSON.stringify(r.report)).not.toContain(TOKEN); // secretos redactados
  });

  it("con HTTPS y clave de webhook presentes sigue sin declarar validación integral (no se ejecutó ningún pago ni webhook)", async () => {
    const { d } = deps({ body: goodMe }, { env: { APP_URL: "https://pruebas.ejemplo.test", MP_WEBHOOK_SECRET: "clave-ficticia" } });
    const r = await runMpCheck(d);
    expect(r.exitCode).toBe(0);
    expect(r.report).toMatchObject({ validacionIntegral: false, integracionCompleta: false, pendiente: [] });
  });

  it.each([
    ["cuenta SIN test_user", { body: { ...goodMe, tags: ["normal"] } }],
    ["cuenta sin tags", { body: { id: 1234567890, site_id: "MLM" } }],
    ["vendedor distinto", { body: { ...goodMe, id: 99999 } }],
    ["HTTP 401", { status: 401, body: { message: "invalid_token" } }],
    ["HTTP 401 aunque el cuerpo parezca válido", { status: 401, body: goodMe }],
    ["HTTP 500", { status: 500, body: {} }],
    ["respuesta que no es JSON", { invalidJson: true }],
    ["respuesta vacía (null)", { body: null }],
    ["id no numérico", { body: { ...goodMe, id: "abc" } }],
    ["id ausente", { body: { site_id: "MLM", tags: ["test_user"] } }],
    ["site_id ausente", { body: { id: 1234567890, tags: ["test_user"] } }],
    ["tags con tipos inválidos", { body: { ...goodMe, tags: [1, 2] } }],
    ["fallo de red", { reject: Object.assign(new Error("ECONNREFUSED"), { name: "TypeError" }) }],
    ["timeout", { reject: Object.assign(new Error("timeout"), { name: "TimeoutError" }) }],
  ] as [string, Me][])("%s → CERO llamadas de creación y salida no cero", async (_n, me) => {
    const { d, calls } = deps(me);
    const r = await runMpCheck(d);
    expect(r.exitCode).not.toBe(0);
    expect(calls.create).toBe(0);
    expect(stageOf(r, "identidad").ok).toBe(false);
    expect(stageOf(r, "preferencia")).toBeUndefined(); // ni siquiera se intentó la etapa de escritura
    expect(r.report.validacionIntegral).toBe(false);
    expect(JSON.stringify(r.report)).not.toContain(TOKEN);
  });

  it("modo live (o cualquier modo distinto de test) → CERO llamadas de red y de creación, salida no cero", async () => {
    for (const mode of ["live", "LIVE", "", undefined, "prod"]) {
      const { d, calls } = deps({ body: goodMe }, { env: { MP_MODE: mode } });
      const r = await runMpCheck(d);
      expect(r.exitCode, String(mode)).not.toBe(0);
      expect(calls, String(mode)).toEqual({ fetch: 0, create: 0 });
      expect(stageOf(r, "configuracion").ok).toBe(false);
    }
  });

  it("configuración incompleta (token ausente, colector ausente o mal formado) → cero llamadas, salida no cero", async () => {
    for (const env of [{ MP_ACCESS_TOKEN: "" }, { MP_ACCESS_TOKEN: undefined }, { MP_COLLECTOR_ID: "" }, { MP_COLLECTOR_ID: "12ab" }, { MP_COLLECTOR_ID: "-5" }, { MP_COLLECTOR_ID: undefined }]) {
      const { d, calls } = deps({ body: goodMe }, { env });
      const r = await runMpCheck(d);
      expect(r.exitCode, JSON.stringify(env)).not.toBe(0);
      expect(calls).toEqual({ fetch: 0, create: 0 });
    }
  });

  it("identificadores: se normalizan (espacios, ceros a la izquierda, número o texto) pero no se aceptan datos incompletos", async () => {
    const ok1 = await runMpCheck(deps({ body: { ...goodMe, id: "1234567890" } }, { env: { MP_COLLECTOR_ID: "  0001234567890 " } }).d);
    expect(ok1.exitCode).toBe(0);
    const bad = await runMpCheck(deps({ body: { ...goodMe, id: "1234567891" } }, { env: { MP_COLLECTOR_ID: "1234567890" } }).d);
    expect(bad.exitCode).not.toBe(0); // una cifra distinta NO coincide
  });

  it("la creación RECHAZADA (excepción) es un fallo real: salida no cero, la identidad figura como correcta y el token no aparece", async () => {
    const { d, calls } = deps({ body: goodMe }, { create: async (token) => { throw new Error(`401 con ${token}`); } });
    const r = await runMpCheck(d);
    expect(r.exitCode).not.toBe(0);
    expect(calls.create).toBe(1);
    expect(stageOf(r, "identidad").ok).toBe(true); // se distinguen las etapas
    expect(stageOf(r, "preferencia")).toMatchObject({ ok: false });
    expect(JSON.stringify(r.report)).not.toContain(TOKEN);
    expect(String(stageOf(r, "preferencia").motivo)).toContain("[token]");
  });

  it.each([
    ["sin id", { sandbox_init_point: "https://sandbox.mercadopago.com.mx/x" }],
    ["sin sandbox_init_point", { id: "pref-1" }],
    ["vacía", {}],
  ])("creación que responde %s → fallo (no se acepta una preferencia incompleta)", async (_n, resp) => {
    const { d } = deps({ body: goodMe }, { create: async () => resp });
    const r = await runMpCheck(d);
    expect(r.exitCode).not.toBe(0);
    expect(stageOf(r, "preferencia").ok).toBe(false);
  });

  it("una preferencia creada NO equivale a cobro/webhook: el informe lo dice y la validación integral nunca es true", async () => {
    const r = await runMpCheck(deps({ body: goodMe }, { env: { APP_URL: "https://x.ejemplo.test", MP_WEBHOOK_SECRET: "k" } }).d);
    expect(r.report.validacionIntegral).toBe(false);
    expect(r.report.noVerificado).toHaveLength(4);
  });
});

describe("H02 · el comando real propaga el código de salida al proceso que lo invoca", () => {
  const run = (envFile: string | null) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|VB_|NODE_OPTIONS|MP_)/.test(k)));
    return spawnSync("node_modules/.bin/tsx", ["scripts/mp-check.ts"], {
      cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 60_000,
      env: { ...clean, ...(envFile ? { MP_CHECK_ENV_FILE: envFile } : {}) } as unknown as NodeJS.ProcessEnv,
    });
  };
  const tmp = (content: string) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vb-mpcheck-")), "env"); fs.writeFileSync(f, content, { mode: 0o600 }); return f; };

  it("archivo de configuración inexistente → salida 1 sin tocar la red", () => {
    const r = run(path.join(os.tmpdir(), "no-existe-vb-mpcheck"));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no se pudo leer la configuración/);
  });

  it("MP_MODE=live → salida 1 y el informe lo marca; el token ficticio no se imprime (cero red: se corta antes)", () => {
    const f = tmp(`MP_MODE=live\nMP_ACCESS_TOKEN=${TOKEN}\nMP_COLLECTOR_ID=1234567890\n`);
    const r = run(f);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/"validacionIntegral": false/);
    expect(r.stdout).toMatch(/MP_MODE debe ser exactamente test/);
    expect(`${r.stdout}${r.stderr}`).not.toContain(TOKEN);
    fs.rmSync(path.dirname(f), { recursive: true, force: true });
  });
});
