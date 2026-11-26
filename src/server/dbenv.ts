import pg from "pg";
import { env } from "./env";

// Cierre en falso del entorno de la base: la aplicación solo sirve operaciones si la base declara EL MISMO entorno
// que APP_ENV. Una base de desarrollo no se usa en producción (ni al revés), aunque cambien las variables.
// La declaración la hace el procedimiento de operación (scripts/declare-env.ts); la app nunca la escribe.
export class EnvironmentError extends Error {
  constructor(public code: "db_environment_undeclared" | "db_environment_mismatch", detail: string) {
    super(`${code}: ${detail}`);
  }
}

let ok: Promise<void> | undefined;

export function assertDbEnvironment(pool: pg.Pool): Promise<void> {
  // Solo se recuerda el ÉXITO; un fallo se vuelve a comprobar en la siguiente operación (y vuelve a fallar cerrado).
  ok ??= check(pool).catch((e) => { ok = undefined; throw e; });
  return ok;
}

async function check(pool: pg.Pool) {
  let kind: string | undefined;
  try {
    kind = (await pool.query("select kind from app_environment limit 1")).rows[0]?.kind;
  } catch (e) {
    if ((e as { code?: string }).code === "42P01") throw new EnvironmentError("db_environment_undeclared", "faltan las migraciones de entorno (npm run db:migrate)");
    throw e;
  }
  if (!kind) throw new EnvironmentError("db_environment_undeclared", "la base no tiene entorno declarado; ejecuta npm run db:declare-env");
  if (kind !== env().dbKind) throw new EnvironmentError("db_environment_mismatch", `la base es de ${kind} pero la aplicación corre en ${env().dbKind}`);
}

export const resetDbEnvForTests = () => { ok = undefined; };
