import sharp from "sharp";
import { UPLOAD } from "@/lib/limits";
import { DomainError } from "./errors";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export function sniff(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(PNG)) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

// Lista positiva JPEG/PNG/WebP: tamaño, firma real del contenido, MIME declarado, extensión,
// dimensiones y decodificación real. No se confía en la extensión ni en el MIME del navegador.
export async function validateImage(buf: Buffer, o: { declaredType: string; filename: string }) {
  if (buf.length === 0) throw new DomainError("upload_empty", 400, "image");
  if (buf.length > UPLOAD.maxBytes) throw new DomainError("upload_too_large", 413, "image");
  const mime = sniff(buf);
  if (!mime) throw new DomainError("upload_type", 415, "image");
  const ext = o.filename.split(".").pop()?.toLowerCase() ?? "";
  if ((o.declaredType && o.declaredType !== mime) || !UPLOAD.extensions[mime].includes(ext))
    throw new DomainError("upload_type_mismatch", 415, "image");
  try {
    const img = sharp(buf, { limitInputPixels: UPLOAD.maxPixels, failOn: "error" });
    const meta = await img.metadata();
    if (!meta.width || !meta.height) throw new Error("no dimensions");
    if (meta.width > UPLOAD.maxSide || meta.height > UPLOAD.maxSide) throw new DomainError("upload_dimensions", 422, "image");
    await img.resize({ width: 16, height: 16, fit: "inside" }).toBuffer(); // fuerza decodificación real
    return { mime, width: meta.width, height: meta.height };
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError(/pixel limit/i.test(String(e)) ? "upload_dimensions" : "upload_corrupt", 422, "image");
  }
}
