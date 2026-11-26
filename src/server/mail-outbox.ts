import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Bandeja de DESARROLLO: correos que no se enviaron a nadie. Son datos de ejecución (no parte del build):
// las llamadas al sistema de archivos llevan turbopackIgnore para que el trazado no incluya todo el proyecto.
type Mail = { to: string; subject: string; text: string; at?: string };
const dir = () => path.resolve(/*turbopackIgnore: true*/ process.env.MAIL_OUTBOX_DIR ?? ".data.nosync/outbox");

export function writeDevOutbox(m: Mail) {
  const d = dir();
  fs.mkdirSync(/*turbopackIgnore: true*/ d, { recursive: true });
  fs.writeFileSync(
    /*turbopackIgnore: true*/ path.join(d, `${Date.now()}-${randomUUID().slice(0, 8)}.json`),
    JSON.stringify({ ...m, at: new Date().toISOString() }, null, 2),
  );
}

export function readDevOutbox(limit = 20): Mail[] {
  const d = dir();
  if (!fs.existsSync(/*turbopackIgnore: true*/ d)) return [];
  return fs
    .readdirSync(/*turbopackIgnore: true*/ d)
    .sort()
    .reverse()
    .slice(0, limit)
    .map((f) => JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ path.join(d, f), "utf8")) as Mail);
}
