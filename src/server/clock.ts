import { env } from "./env";

// Reloj controlable solo fuera de producción (pruebas de caducidad). En producción siempre es la hora real.
let override: Date | null = null;
export const now = (): Date => override ?? new Date();
export const clockOverride = () => override;
export function setClock(d: Date | null) {
  if (env().prod) throw new Error("setClock no está permitido en producción");
  override = d;
}
