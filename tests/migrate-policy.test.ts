import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { LOCAL_DEFAULT_URL, applyAppRole, planMigration, scramVerifier, verifierMatches } from "../scripts/migrate-policy";
import { isLoopbackUrl, pgConfig, SUPABASE_ROOT_CA } from "@/server/db-ssl";
import { closePool } from "@/server/db";
import { sql } from "./helpers";

afterAll(closePool);
const REMOTE = "postgres://postgres.abcdefghij:secreto@aws-0-us-east-1.pooler.supabase.com:5432/postgres";
const STRONG = "x".repeat(8) + randomBytes(12).toString("hex");

describe("política de migraciones: entorno explícito y destino inequívoco", () => {
  it("sin APP_ENV solo se admite el destino local por defecto (y es desarrollo local)", () => {
    expect(planMigration({})).toMatchObject({ ok: true, env: "development", target: "local", url: LOCAL_DEFAULT_URL, fixedAppPassword: true });
  });

  it("APP_ENV ausente + destino remoto → se rechaza; y con URL explícita también exige APP_ENV", () => {
    const r = planMigration({ MIGRATE_DATABASE_URL: REMOTE });
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toMatch(/APP_ENV/);
    expect(planMigration({ MIGRATE_DATABASE_URL: "postgres://postgres:p@localhost:54329/x" })).toMatchObject({ ok: false });
  });

  it("«localhost» en el texto no hace local un destino: usuario, ruta, subdominio o parámetro host se tratan como remotos", () => {
    for (const u of [
      "postgres://localhost:x@evil.example.com/db",
      "postgres://u:p@localhost.evil.example.com/db",
      "postgres://u:p@evil.example.com/localhost",
      "postgres://u:p@evil.example.com/db?host=localhost",
      "postgres://u:p@localhost/db?host=evil.example.com",
      "postgres://u:p@localhost/db?hostaddr=10.0.0.5",
    ]) expect(isLoopbackUrl(u), u).toBe(false);
    for (const u of ["postgres://u:p@localhost:54329/db", "postgres://u:p@127.0.0.1/db", "postgresql://u:p@[::1]:5432/db"]) expect(isLoopbackUrl(u), u).toBe(true);
    // un destino falsamente «local» con APP_ENV=development remoto NO recibe la contraseña fija
    expect(planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: "postgres://localhost:x@evil.example.com/db" })).toMatchObject({ ok: true, target: "remote", fixedAppPassword: false });
  });

  it("desarrollo remoto explícito no recibe la contraseña fija; la fuerte solo viaja si se entrega y es larga", () => {
    const ok = planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: REMOTE, VB_APP_DB_PASSWORD: STRONG });
    expect(ok).toMatchObject({ ok: true, env: "development", target: "remote", fixedAppPassword: false, appPassword: STRONG });
    expect(planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: REMOTE, VB_APP_DB_PASSWORD: "corta" })).toMatchObject({ ok: false });
  });

  it("producción: exige URL de migración, rechaza destino local, rol vb_app y valores de APP_ENV desconocidos", () => {
    expect(planMigration({ APP_ENV: "production" })).toMatchObject({ ok: false });
    expect(planMigration({ APP_ENV: "production", MIGRATE_DATABASE_URL: "postgres://postgres:p@localhost:54329/x" })).toMatchObject({ ok: false });
    expect(planMigration({ APP_ENV: "production", MIGRATE_DATABASE_URL: "postgres://vb_app.abcdefghij:p@aws-0-us-east-1.pooler.supabase.com:5432/postgres" })).toMatchObject({ ok: false });
    expect(planMigration({ APP_ENV: "prod", MIGRATE_DATABASE_URL: REMOTE })).toMatchObject({ ok: false });
    expect(planMigration({ APP_ENV: "production", MIGRATE_DATABASE_URL: REMOTE })).toMatchObject({ ok: true, env: "production", target: "remote", fixedAppPassword: false });
    expect(planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: "http://localhost/db" })).toMatchObject({ ok: false });
  });
});

describe("rol de aplicación: contraseña fuerte, preservada entre ejecuciones y nunca la fija en remoto", () => {
  it("el verificador SCRAM valida solo la contraseña correcta", () => {
    const v = scramVerifier(STRONG);
    expect(v).toMatch(/^SCRAM-SHA-256\$4096:/);
    expect(verifierMatches(v, STRONG)).toBe(true);
    expect(verifierMatches(v, "vb_app_dev")).toBe(false);
    expect(v).not.toContain(STRONG);
  });

  it("PostgreSQL real (rol de prueba aislado): primera vez la fija, repetir la conserva, solo rotar la cambia; jamás vb_app_dev", async () => {
    const role = `vb_pol_${randomBytes(4).toString("hex")}`;
    await sql(`create role ${role} nologin`);
    try {
      const plan = planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: REMOTE, VB_APP_DB_PASSWORD: STRONG });
      if (!plan.ok) throw new Error("plan");
      const c = { query: async (t: string, p?: unknown[]) => { const r = await sql(t, p); return { rows: r as Record<string, unknown>[], rowCount: r.length }; } };
      const verifier = async () => String((await sql("select rolpassword v from pg_authid where rolname = $1", [role]))[0].v);
      const canLogin = async () => (await sql("select rolcanlogin c from pg_roles where rolname = $1", [role]))[0].c;

      expect(await applyAppRole(c, plan, role)).toBe("password-set");
      const first = await verifier();
      expect(await canLogin()).toBe(true);
      expect(verifierMatches(first, STRONG)).toBe(true);
      expect(verifierMatches(first, "vb_app_dev")).toBe(false);

      expect(await applyAppRole(c, plan, role)).toBe("password-preserved"); // repetir NO restablece
      expect(await verifier()).toBe(first);

      const rotate = planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: REMOTE, VB_APP_DB_PASSWORD: STRONG + "2", VB_APP_ROTATE: "1" });
      if (!rotate.ok) throw new Error("plan");
      expect(await applyAppRole(c, rotate, role)).toBe("password-set");
      expect(await verifier()).not.toBe(first);

      // sin contraseña entregada y sin login previo: no se inventa ninguna
      const role2 = `${role}b`;
      await sql(`create role ${role2} nologin`);
      const none = planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: REMOTE });
      if (!none.ok) throw new Error("plan");
      expect(await applyAppRole(c, none, role2)).toBe("no-password-given");
      expect((await sql("select rolcanlogin c from pg_roles where rolname = $1", [role2]))[0].c).toBe(false);
      await sql(`drop role ${role2}`);
    } finally { await sql(`drop role if exists ${role}`); }
  });

  it("solo el plan de desarrollo LOCAL usa la contraseña fija", async () => {
    const stmts: string[] = [];
    const c = { query: async (t: string) => { stmts.push(t); return { rows: [{ rolcanlogin: true }], rowCount: 1 }; } };
    const local = planMigration({});
    if (!local.ok) throw new Error("plan");
    expect(await applyAppRole(c, local)).toBe("fixed-dev-password");
    expect(stmts.join(" ")).toContain("vb_app_dev");
    stmts.length = 0;
    const remote = planMigration({ APP_ENV: "development", MIGRATE_DATABASE_URL: REMOTE });
    if (!remote.ok) throw new Error("plan");
    await applyAppRole(c, remote);
    expect(stmts.join(" ")).not.toContain("vb_app_dev");
  });
});

describe("TLS de la conexión", () => {
  it.each([
    "ssl=0",
    "ssl=true",
    "sslmode=disable",
    "sslmode=no-verify",
    "sslmode=require&uselibpqcompat=true",
    "sslcert=/nonexistent-vb-cert&sslkey=/nonexistent-vb-key&sslrootcert=/nonexistent-vb-ca",
    "sslnegotiation=direct&ssl=0&sslmode=disable",
  ])("pg conserva TLS verificado después de analizar la URL (%s), sin conectar", (query) => {
    const client = new pg.Client(pgConfig(`${REMOTE}?${query}&application_name=vb-test`));
    const parameters = (client as unknown as { connectionParameters: { ssl: pg.ClientConfig["ssl"]; application_name: string } }).connectionParameters;
    expect(parameters.ssl).toEqual({ ca: SUPABASE_ROOT_CA, rejectUnauthorized: true });
    expect(parameters.application_name).toBe("vb-test");
  });
  it("la CA explícita también sobrevive al parser de pg y los parámetros de la URL", () => {
    const ca = "fixture-custom-ca";
    const client = new pg.Client(pgConfig(`${REMOTE}?ssl=0&sslrootcert=/nonexistent-vb-ca`, ca));
    const parameters = (client as unknown as { connectionParameters: { ssl: pg.ClientConfig["ssl"] } }).connectionParameters;
    expect(parameters.ssl).toEqual({ ca, rejectUnauthorized: true });
  });
  it("destino remoto: verificación completa con la raíz fijada y sin sslmode; local: sin TLS", () => {
    const r = pgConfig("postgres://u:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require");
    expect(r.connectionString).not.toContain("sslmode");
    expect(r.ssl).toMatchObject({ rejectUnauthorized: true });
    expect(String((r.ssl as { ca: string }).ca)).toContain("BEGIN CERTIFICATE");
    expect(pgConfig("postgres://u:p@localhost:54329/x").ssl).toBeUndefined();
    expect(pgConfig("postgres://u:p@evil.example.com/localhost").ssl).toBeTruthy();
  });
});
