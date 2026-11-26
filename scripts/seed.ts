// Datos de ejemplo SOLO para desarrollo: un propietario ficticio verificado con un proyecto de ejemplo.
// Se niega a correr en producción. La contraseña se genera al azar y se imprime una vez (no hay valores fijos).
try { process.loadEnvFile(".env"); } catch {}
import { randomBytes } from "node:crypto";
import { getAuth } from "../src/server/auth";
import { closePool, db } from "../src/server/db";
import { env } from "../src/server/env";
import { createExampleProject } from "../src/server/projects";
import { ensureWorkspace } from "../src/server/workspace";

if (env().prod) { console.error("El seed no corre en producción."); process.exit(1); }
const email = `demo-${randomBytes(3).toString("hex")}@ejemplo.test`;
const password = randomBytes(12).toString("base64url");
await getAuth().api.signUpEmail({ body: { email, password, name: "Demo", acceptTerms: true } as never });
await db.q(`update "user" set "emailVerified" = true where email = $1`, [email]);
const u = (await db.one<{ id: string }>(`select id from "user" where email = $1`, [email]))!;
const ws = await ensureWorkspace(u.id);
await createExampleProject(ws);
console.log(`Listo (solo desarrollo).\n  correo: ${email}\n  contraseña: ${password}`);
await closePool();
