import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { env } from "./env";

export type Stored = { body: ReadableStream<Uint8Array>; size: number };
export interface Storage {
  put(key: string, data: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Stored | null>;
  del(key: string): Promise<void>;
}

// Las claves las genera el servidor: <uuid de espacio>/<uuid aleatorio>. Nunca vienen del usuario.
const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;
const check = (k: string) => { if (!KEY.test(k)) throw new Error("invalid storage key"); return k; };

export const makeFsStorage = (): Storage => {
  const base = path.resolve(env().STORAGE_DIR);
  const file = (k: string) => path.join(base, check(k));
  return {
    async put(key, data) {
      fs.mkdirSync(path.dirname(file(key)), { recursive: true });
      fs.writeFileSync(file(key), data, { flag: "wx" });
    },
    async get(key) {
      try {
        const size = fs.statSync(file(key)).size;
        return { size, body: Readable.toWeb(fs.createReadStream(file(key))) as ReadableStream<Uint8Array> };
      } catch { return null; }
    },
    async del(key) { fs.rmSync(file(key), { force: true }); },
  };
};

// Supabase Storage (bucket PRIVADO) con la clave de servicio, solo en el servidor.
export const makeSupabaseStorage = (): Storage => {
  const e = env();
  const base = `${e.SUPABASE_URL}/storage/v1/object`;
  const auth = { Authorization: `Bearer ${e.SUPABASE_SERVICE_ROLE_KEY}`, apikey: e.SUPABASE_SERVICE_ROLE_KEY! };
  const url = (k: string, authed = false) => `${base}/${authed ? "authenticated/" : ""}${e.SUPABASE_STORAGE_BUCKET}/${check(k)}`;
  return {
    async put(key, data, mime) {
      const r = await fetch(url(key), { method: "POST", headers: { ...auth, "Content-Type": mime, "x-upsert": "false" }, body: new Uint8Array(data) });
      if (!r.ok) throw new Error(`storage put ${r.status}`);
    },
    async get(key) {
      const r = await fetch(url(key, true), { headers: auth });
      if (r.status === 404 || r.status === 400) return null;
      if (!r.ok || !r.body) throw new Error(`storage get ${r.status}`);
      return { body: r.body, size: Number(r.headers.get("content-length") ?? 0) };
    },
    async del(key) {
      const r = await fetch(url(key), { method: "DELETE", headers: auth });
      if (!r.ok && r.status !== 404) throw new Error(`storage del ${r.status}`);
    },
  };
};

let cached: Storage | undefined;
export const storage = (): Storage => (cached ??= env().STORAGE_DRIVER === "supabase" ? makeSupabaseStorage() : makeFsStorage());
