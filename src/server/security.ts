import { createHash, createHmac } from "node:crypto";
import { OPS } from "@/lib/limits";
import { db, tx, type Q } from "./db";
import { env } from "./env";

// Se guarda solo un hash con clave del IP (no el IP) para minimizar datos personales.
export const hashIp = (ip: string) => createHmac("sha256", env().authSecret).update(ip).digest("hex").slice(0, 16);
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const cidOf = (h: Headers) => h.get("x-correlation-id");
export const clientIp = (h: Headers) => h.get("x-forwarded-for")?.split(",")[0]?.trim() || "0.0.0.0";

type Detail = Record<string, string | number | boolean | null>;

// Eventos de seguridad: sin secretos ni contenido privado (solo claves y valores escalares explícitos).
export async function logSecurity(
  kind: string,
  o: { userId?: string | null; ip?: string; correlationId?: string | null; detail?: Detail } = {},
  q: Q = db,
) {
  const sql = "insert into security_events(kind, correlation_id, user_id, ip_hash, detail) values ($1,$2,$3,$4,$5)";
  const params = [kind, o.correlationId ?? null, o.userId ?? null, o.ip ? hashIp(o.ip) : null, JSON.stringify(o.detail ?? {})];
  try {
    if (q === db) {
      // Conexión del pool: transacción corta con timeouts LOCALES (set_config(..., true) = SET LOCAL: desaparecen al terminar la
      // transacción y no contaminan la conexión que vuelve al pool). Si la tabla está bloqueada, el servidor cancela el INSERT
      // y la conexión se libera; no se espera indefinidamente ni se adquiere otra conexión mientras se retiene una.
      await tx(async (t) => {
        await t.q("select set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)", [String(OPS.logSqlTimeoutMs), String(OPS.logSqlLockTimeoutMs)]);
        await t.q(sql, params);
      });
    } else {
      await q.q(sql, params); // cliente transaccional ya abierto de quien llama (no se cambian sus timeouts)
    }
  } catch {
    console.error(`security_log_failed kind=${kind}`);
  }
}

// Ventana fija por clave; atómico en base de datos. Devuelve false si se excede el máximo.
export async function rateLimit(key: string, windowSec: number, max: number): Promise<boolean> {
  const r = await db.one<{ count: number }>(
    `insert into rate_limits(key, window_start, count)
     values ($1, to_timestamp(floor(extract(epoch from now()) / $2) * $2), 1)
     on conflict (key, window_start) do update set count = rate_limits.count + 1
     returning count`,
    [key, windowSec],
  );
  return (r?.count ?? 1) <= max;
}
