import { PLAN, addDays } from "@/lib/limits";
import { now } from "./clock";
import { DomainError } from "./errors";
import { db, tx, type Q } from "./db";

export type Workspace = { id: string; name: string; storage_bytes: number; created_at: Date; retention_notice_at: Date | null };
export type Tier = "trial" | "paid" | "expired";
export type Access = {
  tier: Tier;
  trialEndsAt: Date | null;
  paidEndsAt: Date | null;
  accessEndsAt: Date | null; // fin del acceso completo (prueba o pago, lo que termine último)
  graceEndsAt: Date | null; // fin de la lectura/exportación posterior
  writable: boolean;
};

export async function track(wsId: string, name: string, q: Q = db) {
  const day = name === "active_day" ? now().toISOString().slice(0, 10) : "1970-01-01";
  await q.q("insert into analytics_events(workspace_id, name, day) values ($1,$2,$3) on conflict do nothing", [wsId, name, day]);
}

// Un espacio y una sola prueba por cuenta; atómico ante solicitudes simultáneas
// (clave única por propietario + índice único parcial de la prueba).
export async function ensureWorkspace(userId: string): Promise<Workspace> {
  // Camino rápido (casi siempre): ya existe. Solo la primera vez entra a la transacción.
  const existing = await db.one<Workspace>("select * from workspaces where owner_user_id = $1", [userId]);
  if (existing) return existing;
  return tx(async (t) => {
    const ins = await t.one<Workspace>("insert into workspaces(owner_user_id) values ($1) on conflict (owner_user_id) do nothing returning *", [userId]);
    if (ins) {
      const n = now();
      await t.q("insert into access_periods(workspace_id, kind, starts_at, ends_at) values ($1,'trial',$2,$3)", [ins.id, n, addDays(n, PLAN.trial.days)]);
      await track(ins.id, "trial_started", t);
      return ins;
    }
    return (await t.one<Workspace>("select * from workspaces where owner_user_id = $1", [userId]))!;
  });
}

export async function loadAccess(wsId: string, at: Date = now(), q: Q = db): Promise<Access> {
  const rows = await q.q<{ kind: "trial" | "paid"; ends_at: Date }>(
    "select kind, ends_at from valid_access_periods where workspace_id = $1",
    [wsId],
  );
  const max = (xs: Date[]) => (xs.length ? new Date(Math.max(...xs.map((d) => d.getTime()))) : null);
  const trialEndsAt = max(rows.filter((r) => r.kind === "trial").map((r) => r.ends_at));
  const paidEndsAt = max(rows.filter((r) => r.kind === "paid").map((r) => r.ends_at));
  const accessEndsAt = max(rows.map((r) => r.ends_at));
  const tier: Tier = paidEndsAt && paidEndsAt > at ? "paid" : trialEndsAt && trialEndsAt > at ? "trial" : "expired";
  return {
    tier,
    trialEndsAt,
    paidEndsAt,
    accessEndsAt,
    graceEndsAt: accessEndsAt ? addDays(accessEndsAt, PLAN.graceDays) : null,
    writable: tier !== "expired",
  };
}

export async function requireWritable(wsId: string, q: Q = db): Promise<Access> {
  const a = await loadAccess(wsId, now(), q);
  if (!a.writable) throw new DomainError("access_expired", 403);
  return a;
}

export type Usage = {
  activeProjects: number;
  piecesUsed: number;
  periodEndsAt: Date | null;
  storageBytes: number;
  limits: { projects: number; pieces: number; bytes: number; versions: number } | null;
};

export async function loadUsage(ws: Workspace, access: Access): Promise<Usage> {
  const n = now();
  const [p, per] = await Promise.all([
    db.one<{ n: number }>("select count(*)::int n from projects where workspace_id = $1 and archived_at is null and not is_example", [ws.id]),
    access.tier === "expired"
      ? Promise.resolve(undefined)
      : db.one<{ pieces_used: number; ends_at: Date }>(
          "select pieces_used, ends_at from valid_access_periods where workspace_id = $1 and kind = $2 and ends_at > $3 order by starts_at limit 1",
          [ws.id, access.tier, n],
        ),
  ]);
  return {
    activeProjects: p?.n ?? 0,
    piecesUsed: per?.pieces_used ?? 0,
    periodEndsAt: per?.ends_at ?? null,
    storageBytes: ws.storage_bytes,
    limits: access.tier === "expired" ? null : PLAN[access.tier],
  };
}

export async function renameWorkspace(wsId: string, name: string) {
  await requireWritable(wsId);
  await db.q("update workspaces set name = $2 where id = $1", [wsId, name]);
}
