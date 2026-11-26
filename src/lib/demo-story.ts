// Historia de demostración de la landing y del ejemplo público. TODO es ficticio (se rotula así en pantalla) y estático:
// no lee ni escribe en la base, no llama a rutas de aprobación, pago ni correo.
// Una sola historia: v1 → comentario «Ajusta el titular» → v2 corregida → aprobación de la v2.
export type Version = 1 | 2;
export type DemoStatus = "in_review" | "changes_requested" | "approved";

export const STORY = {
  project: "Café Brasa",
  piece: "Cartel de otoño",
  client: "Marta",
  clientRole: "clienta de ejemplo",
  comment: "Ajusta el titular",
  versions: {
    1: { title: "Café de temporada", body: "Bebidas calientes con descuento durante el otoño." },
    2: { title: "2x1 en café, de lunes a jueves", body: "Bebidas calientes con descuento durante el otoño." },
  },
} as const;

export const LAST_PHASE = 3;
// Pasos de la escena (el último es el estado final y no tiene duración).
export const STEPS = [
  { short: "Publicas la v1", note: "Subes la pieza y la compartes: tu cliente ve la versión 1." },
  { short: "Tu cliente comenta", note: `Marta escribe «${STORY.comment}» junto al diseño y pide cambios en la versión 1.` },
  { short: "Publicas la v2", note: "Corriges el titular y publicas la versión 2; la 1 queda en el historial." },
  { short: "Aprobada la v2", note: "Marta aprueba la versión 2 y la decisión queda ligada a esa versión." },
] as const;
export const STEP_MS = [2600, 3400, 3000, 0] as const;

export type Phase = 0 | 1 | 2 | 3;
// Estado visible de la escena en cada fase. Función pura: la aprobación solo existe en la fase 3 y solo de la versión 2.
export function sceneState(phase: Phase) {
  const viewing: Version = phase >= 2 ? 2 : 1;
  const v1: DemoStatus = phase >= 1 ? "changes_requested" : "in_review";
  const v2: DemoStatus | null = phase < 2 ? null : phase === 3 ? "approved" : "in_review";
  return {
    viewing,
    v1,
    v2,
    commentOnV1: phase === 1,
    pin: phase === 1,
    decision: phase === 3 ? ({ version: 2, title: STORY.versions[2].title, by: STORY.client } as const) : null,
    history: phase >= 2 ? ({ version: 1, by: STORY.client, text: STORY.comment } as const) : null,
  };
}

export const STATUS_LABEL: Record<DemoStatus, string> = { in_review: "En revisión", changes_requested: "Cambios solicitados", approved: "Aprobada" };
