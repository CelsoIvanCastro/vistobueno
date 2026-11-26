import type { Q } from "./db";
import { notFound } from "./errors";

// ORDEN COMÚN DE BLOQUEOS. Toda operación que compite por estas filas los toma en este orden (nunca al revés),
// así no hay ciclos de espera entre archivar, decidir, publicar, cobrar y purgar:
//   1) orden de pago (solo cobros)  2) espacio de trabajo  3) proyecto  4) enlace de revisión  5) pieza  6) filas hijas
// El periodo de acceso se bloquea siempre DESPUÉS del espacio (lo hace el trigger de cuota de piezas y el cobro/devolución).
// Espacio: "update" si la operación dispara triggers que bloquean el espacio (crear proyectos/piezas, reactivar,
// cobrar, purgar, borrar cuenta); "share" en el resto (decidir, archivar, publicar...). Nunca se pasa de share a update
// dentro de la misma transacción (evita el clásico interbloqueo por mejora de bloqueo).
export type LockMode = "share" | "update";

export const lockWorkspace = (t: Q, wsId: string, mode: LockMode) =>
  t.one<{ id: string }>(`select id from workspaces where id = $1 for ${mode}`, [wsId]);

export async function lockProject(t: Q, wsId: string, projectId: string, mode: LockMode) {
  const p = await t.one<{ id: string; name: string; is_example: boolean; archived_at: Date | null }>(
    `select id, name, is_example, archived_at from projects where id = $1 and workspace_id = $2 for ${mode}`,
    [projectId, wsId],
  );
  if (!p) throw notFound();
  return p;
}
