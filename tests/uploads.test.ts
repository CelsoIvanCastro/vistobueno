import { afterAll, describe, expect, it } from "vitest";
import { UPLOAD } from "@/lib/limits";
import { closePool } from "@/server/db";
import { createPiece } from "@/server/pieces";
import { createProject } from "@/server/projects";
import { file, jpeg, makeOwner, png, sql, webp } from "./helpers";
import sharp from "sharp";

afterAll(closePool);

async function setup() {
  const { ws } = await makeOwner();
  return { ws, p: await createProject(ws, "Cliente") };
}
const base = { title: "Pieza", body: "", alt: "Descripción" };
const bytes = async (wsId: string) => Number((await sql("select storage_bytes from workspaces where id = $1", [wsId]))[0].storage_bytes);

describe("subida de imágenes: lista positiva JPEG/PNG/WebP con contenido real", () => {
  it("acepta JPEG, PNG y WebP válidos", async () => {
    const { ws, p } = await setup();
    for (const [buf, name, type] of [[await jpeg(), "a.jpg", "image/jpeg"], [await png(), "b.png", "image/png"], [await webp(), "c.webp", "image/webp"]] as const) {
      await expect(createPiece(ws, p, { ...base, file: file(buf, name, type) })).resolves.toBeTruthy();
    }
    expect(await bytes(ws.id)).toBeGreaterThan(0);
  });

  const rejects: [string, () => Promise<ReturnType<typeof file>>, string][] = [
    ["extensión engañosa: PNG real llamado .jpg", async () => file(await png(), "foto.jpg", "image/jpeg"), "upload_type_mismatch"],
    ["MIME declarado engañoso", async () => file(await jpeg(), "foto.jpg", "image/png"), "upload_type_mismatch"],
    ["ejecutable disfrazado de .png", async () => file(Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00 programa"), "x.png", "image/png"), "upload_type"],
    ["SVG (no permitido)", async () => file(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "x.svg", "image/svg+xml"), "upload_type"],
    ["HTML disfrazado", async () => file(Buffer.from("<html><script>alert(1)</script></html>......"), "x.png", "image/png"), "upload_type"],
    ["PDF (no permitido)", async () => file(Buffer.from("%PDF-1.7 contenido......"), "x.pdf", "application/pdf"), "upload_type"],
    ["PNG truncado (cabecera válida, cuerpo corrupto)", async () => file((await png(200, 200)).subarray(0, 60), "x.png", "image/png"), "upload_corrupt"],
    ["sobredimensionado (> 4 MB)", async () => file(Buffer.concat([await png(), Buffer.alloc(UPLOAD.maxBytes + 1)]), "x.png", "image/png"), "upload_too_large"],
    ["dimensiones excesivas", async () => file(await sharp({ create: { width: UPLOAD.maxSide + 1, height: 10, channels: 3, background: "#000" } }).png().toBuffer(), "x.png", "image/png"), "upload_dimensions"],
    ["archivo vacío", async () => file(Buffer.alloc(0), "x.png", "image/png"), "upload_empty"],
  ];
  for (const [name, make, expected] of rejects) {
    it(`rechaza: ${name}`, async () => {
      const { ws, p } = await setup();
      await expect(createPiece(ws, p, { ...base, file: await make() })).rejects.toMatchObject({ code: expected });
      expect(await bytes(ws.id)).toBe(0); // un rechazo no consume cuota
      expect((await sql("select count(*)::int n from pieces where workspace_id = $1", [ws.id]))[0].n).toBe(0);
    });
  }

  it("una pieza necesita imagen o texto; el texto largo se rechaza", async () => {
    const { ws, p } = await setup();
    await expect(createPiece(ws, p, { title: "Vacía", body: "", alt: "" })).rejects.toMatchObject({ code: "piece_empty" });
    await expect(createPiece(ws, p, { title: "Larga", body: "x".repeat(5001), alt: "" })).rejects.toMatchObject({ code: "too_long" });
  });
});

describe("validación de campos por API", () => {
  it("un título vacío o ausente es un error de validación, no un fallo interno", async () => {
    const { ws, p } = await setup();
    await expect(createPiece(ws, p, { title: "   ", body: "x", alt: "" })).rejects.toMatchObject({ code: "required", status: 400 });
    await expect(createPiece(ws, p, { title: undefined, body: "x", alt: "" })).rejects.toMatchObject({ code: "required" });
  });
});
