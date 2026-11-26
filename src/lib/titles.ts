// Título de una versión. Una versión PUBLICADA sin título (heredada de antes de 0011, cuyo título es irrecuperable) muestra
// una indicación neutra: NUNCA se sustituye por el título de trabajo mutable de la pieza ni por el de otra versión.
export const TITLE_UNAVAILABLE = "Título histórico no disponible";

type V = { state?: "draft" | "published"; title: string | null };
// Para el PROPIETARIO: un borrador heredado sin título muestra el título de trabajo (es el que él mismo está editando).
export const ownerVersionTitle = (v: V, workingTitle: string) => v.title ?? (v.state === "draft" ? workingTitle : TITLE_UNAVAILABLE);
// Para el REVISOR: solo existen versiones publicadas; sin título propio = indicación neutra.
export const publicVersionTitle = (v: { title: string | null }) => v.title ?? TITLE_UNAVAILABLE;
