import { afterAll, afterEach, describe, expect, it } from "vitest";
import { POST as authPost } from "@/app/api/auth/[...all]/route";
import { closePool } from "@/server/db";
import { reserveObject } from "@/server/files";
import { newDatabase, makeOwner, png, sql, useEnv } from "./helpers";

// Topes de la beta sobre infraestructura gratuita compartida: SIGNUP_MAX_ACCOUNTS y STORAGE_GLOBAL_CAP_BYTES. PostgreSQL real.
afterAll(closePool);
let restore: (() => Promise<void>) | undefined;
afterEach(async () => { await restore?.(); restore = undefined; });
const meta = { mime: "image/png", width: 64, height: 64 };

describe("tope global de archivos", () => {
  it("rechaza la subida que sobrepasaría el tope (sin tocar la base ni el almacenamiento) y deja pasar bajo el tope", async () => {
    const o = await makeOwner("tope");
    const buf = await png();
    const used = Number((await sql("select coalesce(sum(bytes),0)::float8 n from storage_objects"))[0].n);
    restore = await useEnv({ STORAGE_GLOBAL_CAP_BYTES: String(Math.floor(used + buf.length - 1)) });
    const before = Number((await sql("select count(*)::int n from storage_objects"))[0].n);
    await expect(reserveObject(o.ws.id, meta, buf)).rejects.toMatchObject({ code: "capacity_full" });
    expect(Number((await sql("select count(*)::int n from storage_objects"))[0].n)).toBe(before); // no quedó ninguna reserva
    await restore(); restore = await useEnv({ STORAGE_GLOBAL_CAP_BYTES: String(Math.ceil(used + buf.length + 1_000_000)) });
    const ok = await reserveObject(o.ws.id, meta, buf);
    expect(ok.id).toBeTruthy();
    await restore(); restore = undefined;
    await sql("delete from storage_objects where id = $1", [ok.id]).catch(() => {}); // limpieza (el archivo vive en el directorio temporal de la prueba)
  });
});

describe("tope de cuentas", () => {
  it("con el cupo lleno el alta responde 403 SIGNUP_CAPACITY; con cupo libre llega a Better Auth", async () => {
    const db = await newDatabase("vb_cap", { declare: "development" });
    const { default: pgm } = await import("pg");
    const c = new pgm.Client({ connectionString: db.admin }); await c.connect();
    await c.query(`insert into "user"(id, name, email, "emailVerified") values ('u-cap','x','cap@ejemplo.test',true)`);
    await c.end();
    const req = () => new Request("http://localhost:3000/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify({ email: "nuevo@ejemplo.test", password: "x", name: "x" }) });
    restore = await useEnv({ SIGNUP_MAX_ACCOUNTS: "1", DATABASE_URL: db.app });
    const full = await authPost(req());
    expect(full.status).toBe(403);
    expect((await full.json()).code).toBe("SIGNUP_CAPACITY");
    await restore(); restore = await useEnv({ SIGNUP_MAX_ACCOUNTS: "2", DATABASE_URL: db.app });
    expect((await authPost(req())).status).not.toBe(403); // llega a Better Auth (rechaza por datos, no por cupo)
  });
});
