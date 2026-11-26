import { afterAll, describe, expect, it } from "vitest";
import { PLAN } from "@/lib/limits";
import { closePool } from "@/server/db";
import { sql } from "./helpers";

afterAll(closePool);

describe("esquema y privilegios (PostgreSQL real)", () => {
  it("plan_limits coincide con las constantes del producto", async () => {
    const rows = await sql("select * from plan_limits order by tier");
    const paid = rows.find((r) => r.tier === "paid");
    const trial = rows.find((r) => r.tier === "trial");
    expect([paid.max_projects, paid.max_pieces, Number(paid.max_bytes), paid.max_versions]).toEqual([PLAN.paid.projects, PLAN.paid.pieces, PLAN.paid.bytes, PLAN.paid.versions]);
    expect([trial.max_projects, trial.max_pieces, Number(trial.max_bytes), trial.max_versions]).toEqual([PLAN.trial.projects, PLAN.trial.pieces, PLAN.trial.bytes, PLAN.trial.versions]);
  });

  it("todas las tablas públicas tienen RLS y anon/authenticated no pueden leer ninguna (acceso directo a la API de datos)", async () => {
    const tables = (await sql("select tablename, rowsecurity from pg_tables where schemaname = 'public'")) as { tablename: string; rowsecurity: boolean }[];
    expect(tables.length).toBeGreaterThan(20);
    expect(tables.filter((t) => !t.rowsecurity)).toEqual([]);
    for (const role of ["anon", "authenticated"]) {
      for (const t of tables) {
        const r = await sql(`select has_table_privilege('${role}', 'public."${t.tablename}"', 'select,insert,update,delete') as p`);
        expect(r[0].p, `${role} sobre ${t.tablename}`).toBe(false);
      }
      const fns = await sql(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('${role}', p.oid, 'execute')`);
      expect(fns).toEqual([]);
    }
  });

  it("SET ROLE anon recibe permission denied de verdad", async () => {
    const { Client } = await import("pg");
    const c = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
    await c.connect();
    await c.query("set role anon");
    await expect(c.query("select * from projects")).rejects.toThrow(/permission denied/);
    await expect(c.query('select * from "user"')).rejects.toThrow(/permission denied/);
    await c.end();
  });

  it("la aplicación (vb_app) no es superusuaria, no salta RLS y no puede modificar historial inmutable", async () => {
    const { Client } = await import("pg");
    const c = new Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    const r = (await c.query("select rolsuper, rolbypassrls from pg_roles where rolname = current_user")).rows[0];
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false });
    await expect(c.query("update decisions set decision = 'approved'")).rejects.toThrow(/permission denied/);
    await expect(c.query("delete from payment_events")).rejects.toThrow(/permission denied/);
    await expect(c.query("update security_events set kind = 'x'")).rejects.toThrow(/permission denied/);
    await expect(c.query("create table x(a int)")).rejects.toThrow(/permission denied/);
    await c.end();
  });
});
