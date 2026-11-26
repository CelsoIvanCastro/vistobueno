import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closePool } from "@/server/db";
import { sendMail, processMailQueue, setMailTransportForTests, type Msg } from "@/server/mail";
import { PROD_ENV, sql, useEnv } from "./helpers";

// Barrera de transporte de los entornos de pruebas: solo se envía a MAIL_ALLOWED_RECIPIENTS. PostgreSQL real, proveedor doble.
afterAll(closePool);
let restore: (() => Promise<void>) | undefined;
afterEach(async () => { setMailTransportForTests(null); await restore?.(); restore = undefined; await sql("delete from outbound_mail"); });

const OK = "autorizado@ejemplo.test";
async function seed(to: string) {
  const userId = randomUUID();
  await sql(`insert into "user"(id, name, email, "emailVerified") values ($1,'c',$2,true)`, [userId, `${userId.slice(0, 8)}-${to}`]);
  const r = await sql(
    `insert into outbound_mail(kind, to_email, user_id, subject, body, state, expires_at, next_attempt_at, created_at)
     values ('password_reset', $1, $2, 'Asunto', 'cuerpo con enlace secreto', 'pending', now() + interval '2 hours', now() - interval '1 second', now() - interval '1 minute') returning id`, [to, userId]);
  return r[0].id as string;
}

describe("restricción de destinatarios en el transporte (entorno de pruebas)", () => {
  it("la cola solo entrega al destinatario autorizado; el ajeno falla de forma permanente, sin reintento y sin cuerpo", async () => {
    restore = await useEnv({ MAIL_ALLOWED_RECIPIENTS: `  ${OK.toUpperCase()} `, RESEND_API_KEY: undefined });
    const sent: string[] = [];
    setMailTransportForTests(async (m: Msg) => { sent.push(m.to); return { status: "sent" }; });
    const good = await seed(OK);
    const bad = await seed("tercero@ejemplo.test");
    const old = await seed("antiguo@otro.test"); // «mensaje antiguo» ya en la cola
    const r = await processMailQueue({ limit: 10 });
    expect(sent).toEqual([OK]); // el proveedor solo vio al autorizado (la comparación ignora mayúsculas y espacios)
    expect(r.sent).toBe(1);
    expect(r.permanentlyFailed).toBe(2);
    const rows = await sql("select id, state, attempts, body, last_error from outbound_mail");
    const by = (id: string) => rows.find((x) => x.id === id)!;
    expect(by(good)).toMatchObject({ state: "sent", body: null });
    for (const id of [bad, old]) expect(by(id)).toMatchObject({ state: "failed", body: null, last_error: "recipient_not_allowed" });
    // otra pasada no reintenta ni envía nada
    expect((await processMailQueue({ limit: 10 })).claimed).toBe(0);
    expect(sent).toEqual([OK]);
  });

  it("sendMail (avisos y soporte) también se rechaza para destinos ajenos, sin llamar al proveedor", async () => {
    restore = await useEnv({ MAIL_ALLOWED_RECIPIENTS: OK });
    let calls = 0;
    setMailTransportForTests(async () => { calls++; return { status: "sent" }; });
    expect(await sendMail({ to: "ajeno@ejemplo.test", subject: "x", text: "y" })).toEqual({ status: "failed", reason: "recipient_not_allowed" });
    expect(calls).toBe(0);
    expect((await sendMail({ to: OK, subject: "x", text: "y" })).status).toBe("sent");
  });

  it("sin la variable no hay restricción; con valor inválido o en producción la configuración se rechaza", async () => {
    let calls = 0;
    setMailTransportForTests(async () => { calls++; return { status: "sent" }; });
    expect((await sendMail({ to: "cualquiera@ejemplo.test", subject: "x", text: "y" })).status).toBe("sent");
    expect(calls).toBe(1);
    restore = await useEnv({ MAIL_ALLOWED_RECIPIENTS: "no-es-un-correo" });
    await expect(sendMail({ to: OK, subject: "x", text: "y" })).rejects.toThrow(/MAIL_ALLOWED_RECIPIENTS/);
    await restore(); restore = undefined;
    await expect(useEnv({ ...PROD_ENV, DATABASE_URL: process.env.DATABASE_URL, MAIL_ALLOWED_RECIPIENTS: OK }).then(async (r) => { try { await sendMail({ to: OK, subject: "x", text: "y" }); } finally { await r(); } })).rejects.toThrow(/producción/);
  });
});
