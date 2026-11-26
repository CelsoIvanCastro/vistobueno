import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Ejecuta los entrypoints con pg sustituido: observa las opciones de TODAS sus conexiones,
// sin abrir sockets, leer .env ni modificar un esquema.
const captured = vi.hoisted(() => ({ configs: [] as unknown[], declared: false }));
vi.mock("pg", () => ({
  default: {
    Client: class {
      constructor(config: unknown) { captured.configs.push(config); }
      async connect() {}
      async end() {}
      async query(sql: string) {
        let rows: Record<string, unknown>[] = [];
        if (sql.startsWith("select 1 from schema_migrations")) rows = [{ exists: 1 }];
        else if (sql.includes("to_regclass('public.app_environment')")) rows = [{ t: "app_environment" }];
        else if (sql.includes("to_regclass('public.dev_provider_payments')")) rows = [{ t: null }];
        else if (sql.startsWith("select kind from app_environment")) rows = captured.declared ? [{ kind: "production" }] : [];
        else if (sql.includes("count(*)")) rows = [{ n: 0 }];
        else if (sql.includes("rolcanlogin")) rows = [{ rolcanlogin: true }];
        return { rows, rowCount: rows.length };
      }
    },
  },
}));

const savedArgv = process.argv;
const ca = "fixture-ca-for-migration-and-declaration";

beforeEach(() => {
  vi.resetModules();
  captured.configs.length = 0;
  captured.declared = false;
  vi.spyOn(process, "loadEnvFile").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("MIGRATE_DATABASE_URL", "postgres://owner:fixture@database.example.invalid/app?ssl=0");
  vi.stubEnv("DATABASE_SSL_CA", ca);
  vi.stubEnv("VB_APP_DB_PASSWORD", undefined);
  vi.stubEnv("VB_APP_ROTATE", undefined);
});
afterEach(() => {
  process.argv = savedArgv;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("CA configurada en las herramientas de despliegue", () => {
  it("migrate usa la CA tanto al migrar como al configurar el rol", async () => {
    captured.declared = true;
    process.argv = [process.execPath, path.resolve("scripts/migrate.ts")];
    await import("../scripts/migrate");
    expect(captured.configs).toHaveLength(2);
    for (const config of captured.configs) {
      expect(config).toMatchObject({ ssl: { ca, rejectUnauthorized: true } });
    }
  });

  it("declare-env usa la misma CA al declarar una base nueva", async () => {
    process.argv = [process.execPath, path.resolve("scripts/declare-env.ts"), "production", "--confirm"];
    await import("../scripts/declare-env");
    expect(captured.configs).toHaveLength(1);
    expect(captured.configs[0]).toMatchObject({ ssl: { ca, rejectUnauthorized: true } });
  });
});
