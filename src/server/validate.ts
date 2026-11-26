import { DomainError, notFound } from "./errors";

// Validación en la frontera: tipo, longitud y caracteres de control. Texto plano siempre;
// al mostrarlo, React lo codifica. Las consultas van parametrizadas.
export function cleanText(
  v: unknown,
  max: number,
  field: string,
  o: { required?: boolean; multiline?: boolean } = {},
): string {
  if (v == null) v = "";
  if (typeof v !== "string") throw new DomainError("invalid_input", 400, field);
  const ctl = o.multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g;
  const s = v.normalize("NFC").replace(/\r\n?/g, "\n").replace(ctl, "").trim();
  if (o.required && !s) throw new DomainError("required", 400, field);
  if (s.length > max) throw new DomainError("too_long", 400, field);
  return s;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID.test(s);
// Un identificador mal formado es "no existe", igual que uno de otra cuenta.
export const uuid = (v: unknown): string => {
  if (!isUuid(v)) throw notFound();
  return v.toLowerCase();
};
