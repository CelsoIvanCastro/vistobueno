import pg from "pg";
import { clockOverride } from "./clock";
import { pgConfig } from "./db-ssl";
import { env } from "./env";
import { assertDbEnvironment, resetDbEnvForTests } from "./dbenv";
import { DomainError } from "./errors";

pg.types.setTypeParser(20, (v) => Number(v)); // int8 → number (bytes < 2^53)

const g = globalThis as unknown as { __vbPool?: pg.Pool };
export const pool = (): pg.Pool =>
  (g.__vbPool ??= new pg.Pool({ ...pgConfig(env().databaseUrl, env().DATABASE_SSL_CA), max: env().dbPoolMax, idleTimeoutMillis: 10_000 }));
export const closePool = async () => { await g.__vbPool?.end(); g.__vbPool = undefined; resetDbEnvForTests(); };

export type Q = {
  q<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
};

// Errores con SQLSTATE VBxxx los lanzan los triggers de límites/inmutabilidad.
function mapError(e: unknown): unknown {
  const err = e as { code?: string; message?: string };
  if (err?.code?.startsWith("VB")) return new DomainError(err.message ?? "db_rule", 409);
  return e;
}

const wrap = (c: pg.Pool | pg.PoolClient): Q => ({
  async q(sql, params) {
    try { return (await c.query(sql, params)).rows as never; } catch (e) { throw mapError(e); }
  },
  async one(sql, params) {
    try { return (await c.query(sql, params)).rows[0] as never; } catch (e) { throw mapError(e); }
  },
});

export async function tx<T>(fn: (db: Q) => Promise<T>): Promise<T> {
  await assertDbEnvironment(pool());
  const client = await pool().connect();
  try {
    await client.query("begin");
    const clk = clockOverride();
    if (clk) await client.query("select set_config('vb.now', $1, true)", [clk.toISOString()]);
    const out = await fn(wrap(client));
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw mapError(e);
  } finally {
    client.release();
  }
}

// Lecturas fuera de transacción; si hay reloj controlado se ejecutan dentro de una para que vb_now() lo respete.
export const db: Q = {
  q: async (sql, params) => { await assertDbEnvironment(pool()); return clockOverride() ? tx((d) => d.q(sql, params)) : wrap(pool()).q(sql, params); },
  one: async (sql, params) => { await assertDbEnvironment(pool()); return clockOverride() ? tx((d) => d.one(sql, params)) : wrap(pool()).one(sql, params); },
};

export const isUnique = (e: unknown) => (e as { code?: string })?.code === "23505";

// Lecturas coherentes entre varias consultas (una sola instantánea): evita mostrar, por ejemplo, el contenido
// de una versión nueva con el estado de la anterior si alguien publica a mitad de la lectura.
export async function snapshot<T>(fn: (db: Q) => Promise<T>): Promise<T> {
  await assertDbEnvironment(pool());
  const client = await pool().connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    const clk = clockOverride();
    if (clk) await client.query("select set_config('vb.now', $1, true)", [clk.toISOString()]);
    const out = await fn(wrap(client));
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw mapError(e);
  } finally {
    client.release();
  }
}
