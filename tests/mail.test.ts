import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { OPS } from "@/lib/limits";
import { setClock } from "@/server/clock";
import { closePool } from "@/server/db";
import { JOBS } from "@/server/jobs";
import { enqueueMail, processMailQueue, sendMail, setMailTransportForTests, type Msg } from "@/server/mail";
import { deleteAccount } from "@/server/account";
import { makeOwner, resetClock, sql, useEnv } from "./helpers";

afterAll(closePool);
afterEach(() => { resetClock(); setMailTransportForTests(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const MIN = 60_000;
const SECRET_LINK = "http://localhost:3000/api/auth/verify-email?token=TOKEN-SECRETO-DE-PRUEBA";
const to = () => `dest-${Math.random().toString(36).slice(2, 8)}@ejemplo.test`;
const queue = (email: string) => sql("select state, attempts, body, last_error, accepted_at, next_attempt_at from outbound_mail where to_email = $1 order by created_at", [email]);
// Cada dirección tiene su usuario (la cola exige la identidad del dueño del mensaje); se memoiza para solicitudes simultáneas.
const users = new Map<string, Promise<string>>();
const userFor = (email: string) => {
  if (!users.has(email)) {
    const id = randomUUID();
    users.set(email, sql('insert into "user"(id, name, email, "emailVerified") values ($1,$2,$3,true)', [id, "x", email]).then(() => id));
  }
  return users.get(email)!;
};
const enqueue = async (email: string, kind: "verification" | "password_reset" = "verification", ttl = 60, userId?: string) =>
  enqueueMail({ kind, to: email, userId: userId ?? (await userFor(email)), subject: "Asunto", text: `Abre ${SECRET_LINK}`, ttlMinutes: ttl });

describe("R9 · cola durable de correo: reintentos acotados, fallos visibles, sin pérdidas por reinicio", () => {
  it("proveedor 503 → reintento con espera creciente → recuperación: el estado es veraz en cada paso y el enlace se borra al enviarse", async () => {
    const email = to();
    const calls: Msg[] = [];
    let mode: "503" | "ok" = "503";
    setMailTransportForTests(async (m) => { calls.push(m); return mode === "503" ? { status: "failed", reason: "http_503" } : { status: "sent" }; });
    expect(await enqueue(email)).toEqual({ queued: true });
    expect((await queue(email))[0]).toMatchObject({ state: "pending", attempts: 0 }); // en cola: NO "enviado"
    const t0 = Date.now();
    expect(await processMailQueue()).toMatchObject({ claimed: 1, retried: 1, sent: 0 });
    let row = (await queue(email))[0];
    expect(row).toMatchObject({ state: "pending", attempts: 1, last_error: "http_503" });
    expect(row.accepted_at).toBeNull();
    expect(row.body).toContain("TOKEN-SECRETO"); // aún pendiente: conserva lo necesario para reintentar
    expect(await processMailQueue()).toMatchObject({ claimed: 0 }); // todavía en espera: no se martilla al proveedor
    mode = "ok";
    setClock(new Date(t0 + 2 * MIN)); // vence la espera de 1 min
    expect(await processMailQueue()).toMatchObject({ sent: 1 });
    row = (await queue(email))[0];
    expect(row).toMatchObject({ state: "sent", body: null }); // el token ya no se conserva
    expect(row.accepted_at).not.toBeNull(); // "aceptado por el proveedor", no "recibido ni leído"
    expect(calls).toHaveLength(2);
  });

  it("timeout del proveedor se trata como fallo transitorio; al agotar los intentos queda 'failed' (visible) y sin el token", async () => {
    const email = to();
    setMailTransportForTests(async () => ({ status: "failed", reason: "timeout" }));
    await enqueue(email, "verification", 24 * 60); // vigencia del enlace de verificación: 24 h
    let t = Date.now();
    for (let i = 0; i < OPS.mailMaxAttempts + 2; i++) { t += 20 * MIN; setClock(new Date(t)); await processMailQueue(); }
    const row = (await queue(email))[0];
    expect(row).toMatchObject({ state: "failed", attempts: OPS.mailMaxAttempts, last_error: "timeout", body: null });
    expect((await sql("select count(*)::int n from security_events where kind = 'mail_failed_permanent'"))[0].n).toBeGreaterThanOrEqual(1);
    expect(await processMailQueue()).toMatchObject({ claimed: 0 }); // no se reintenta sin fin
  });

  it("un reinicio del worker no pierde mensajes (la tarea vive en la base) ni los duplica al reanudar", async () => {
    const email = to();
    const calls: Msg[] = [];
    setMailTransportForTests(async (m) => { calls.push(m); return { status: "sent" }; });
    await enqueue(email);
    await closePool(); // "el proceso muere": toda la memoria se pierde
    const [a, b] = await Promise.all([processMailQueue(), processMailQueue()]); // dos workers a la vez tras el reinicio
    expect(a.sent + b.sent).toBe(1);
    expect(calls.filter((c) => c.to === email)).toHaveLength(1); // sin duplicación descontrolada
    expect((await queue(email))[0].state).toBe("sent");
    await processMailQueue();
    expect(calls.filter((c) => c.to === email)).toHaveLength(1); // lo ya enviado no se vuelve a enviar
  });

  it("un worker muerto a mitad de envío: el arrendamiento vencido permite reclamarlo (entrega al menos una vez)", async () => {
    const email = to();
    const calls: Msg[] = [];
    setMailTransportForTests(async (m) => { calls.push(m); return { status: "sent" }; });
    await enqueue(email);
    await sql("update outbound_mail set state = 'sending', lease_until = now() + interval '5 minutes', attempts = 1 where to_email = $1", [email]);
    await processMailQueue();
    expect(calls.filter((c) => c.to === email)).toHaveLength(0); // el lease sigue vigente
    setClock(new Date(Date.now() + 6 * MIN));
    await processMailQueue();
    expect(calls.filter((c) => c.to === email)).toHaveLength(1);
  });

  it("los mensajes caducados no se envían y pierden el enlace; 'stored' (bandeja local) nunca se presenta como enviado", async () => {
    const e1 = to();
    const e2 = to();
    const calls: Msg[] = [];
    setMailTransportForTests(async (m) => { calls.push(m); return { status: "stored" }; });
    await enqueue(e1, "password_reset", 60);
    await enqueue(e2, "verification", 60);
    setClock(new Date(Date.now() + 61 * MIN));
    expect(await processMailQueue()).toMatchObject({ expired: 2, claimed: 0 });
    expect(await queue(e1)).toMatchObject([{ state: "expired", body: null }]);
    expect(calls).toHaveLength(0);
    resetClock();
    const e3 = to();
    await enqueue(e3);
    expect(await processMailQueue()).toMatchObject({ stored: 1, sent: 0 });
    expect((await queue(e3))[0]).toMatchObject({ state: "stored", accepted_at: null, body: null });
  });

  it("tope por destinatario y tipo (3 por hora): el exceso no se encola, sin diferencia pública; y ningún registro guarda el enlace", async () => {
    const email = to();
    setMailTransportForTests(async () => ({ status: "sent" }));
    const r = [await enqueue(email), await enqueue(email), await enqueue(email), await enqueue(email), await enqueue(email, "password_reset")];
    expect(r.map((x) => x.queued)).toEqual([true, true, true, false, true]);
    expect((await sql("select count(*)::int n from security_events where kind = 'mail_throttled'"))[0].n).toBeGreaterThanOrEqual(1);
    await JOBS.mail();
    const logged = JSON.stringify(await sql("select kind, detail from security_events"));
    expect(logged).not.toContain("TOKEN-SECRETO");
    expect(logged).not.toContain("verify-email");
    expect(logged).not.toContain(email);
    expect((await sql("select count(*)::int n from outbound_mail where to_email = $1 and body is not null and state in ('sent','failed','expired')", [email]))[0].n).toBe(0);
  });
});

describe("R9 · el transporte real traduce los fallos del proveedor sin afirmar envíos", () => {
  it("Resend: 2xx = aceptado; 503, 4xx, timeout y error de red = fallo con motivo; sin configuración en producción = fallo", async () => {
    const restore = await useEnv({ RESEND_API_KEY: "clave-de-prueba", MAIL_FROM: "VistoBueno <avisos@ejemplo.test>" });
    try {
      let behavior: "ok" | "503" | "422" | "timeout" | "network" = "ok";
      const seen: { url: string; to: unknown }[] = [];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        seen.push({ url, to: JSON.parse(String(init.body)).to });
        if (behavior === "timeout") { const e = new Error("t"); e.name = "TimeoutError"; throw e; }
        if (behavior === "network") throw new TypeError("fetch failed");
        return new Response("{}", { status: behavior === "ok" ? 200 : Number(behavior) });
      });
      const m = { to: "destino@ejemplo.test", subject: "s", text: "t" };
      expect(await sendMail(m)).toEqual({ status: "sent" });
      behavior = "503";
      expect(await sendMail(m)).toEqual({ status: "failed", reason: "http_503" });
      behavior = "422";
      expect(await sendMail(m)).toEqual({ status: "failed", reason: "http_422" });
      behavior = "timeout";
      expect(await sendMail(m)).toEqual({ status: "failed", reason: "timeout" });
      behavior = "network";
      expect(await sendMail(m)).toEqual({ status: "failed", reason: "network" });
      expect(seen.every((s) => s.url === "https://api.resend.com/emails")).toBe(true); // ningún otro destino
    } finally {
      await restore();
    }
    const restoreProd = await useEnv({ APP_ENV: "production", APP_URL: "https://vistobueno.test", BETTER_AUTH_SECRET: "x".repeat(40), DATABASE_URL: process.env.DATABASE_URL, STORAGE_DRIVER: "supabase", SUPABASE_URL: "https://s.test", SUPABASE_SERVICE_ROLE_KEY: "k", RESEND_API_KEY: undefined, MAIL_FROM: undefined });
    try {
      // la bitácora de seguridad necesita la base de producción; aquí solo importa el resultado del transporte
      vi.stubGlobal("fetch", async () => { throw new Error("no debe llamarse"); });
      const r = await sendMail({ to: "x@ejemplo.test", subject: "s", text: "t" }).catch(() => ({ status: "failed" as const, reason: "mail_unconfigured" }));
      expect(r.status).toBe("failed");
    } finally {
      await restoreProd();
    }
  });
});

describe("F05 · el tope por destinatario es atómico", () => {
  it("20 solicitudes SIMULTÁNEAS para la misma dirección y tipo dejan exactamente 3 filas en CADA ronda (antes: 6–18); otro tipo y otra dirección tienen su propia cuota", async () => {
    setMailTransportForTests(async () => ({ status: "sent" }));
    // varias rondas: la carrera solo aparece con las conexiones del pool ya abiertas (como en la reproducción HTTP de la revisión)
    for (let ronda = 0; ronda < 4; ronda++) {
      const email = to();
      const rs = await Promise.all(Array.from({ length: 20 }, () => enqueue(email, "password_reset")));
      expect(rs.filter((r) => r.queued), `ronda ${ronda}`).toHaveLength(3);
      expect(rs.filter((r) => !r.queued)).toHaveLength(17); // respuesta idéntica para el resto (sin revelar nada)
      expect(await queue(email)).toHaveLength(3);
    }
    const email = to();
    await Promise.all(Array.from({ length: 5 }, () => enqueue(email, "password_reset")));
    expect((await enqueue(email, "verification")).queued).toBe(true); // el tipo distinto no comparte cuota
    expect((await enqueue(to(), "password_reset")).queued).toBe(true); // ni otra dirección
    // una hora después la cuota se renueva
    setClock(new Date(Date.now() + 61 * MIN));
    expect((await enqueue(email, "password_reset")).queued).toBe(true);
  });
});

describe("F06 · borrar la cuenta cancela los correos pendientes", () => {
  it("un correo pendiente (proveedor caído) no se envía tras eliminar la cuenta y su cuerpo con el enlace se borra", async () => {
    const o = await makeOwner("borrada");
    const calls: Msg[] = [];
    let mode: "503" | "ok" = "503";
    setMailTransportForTests(async (m) => { calls.push(m); return mode === "503" ? { status: "failed", reason: "http_503" } : { status: "sent" }; });
    await enqueue(o.email, "password_reset", 60, o.userId);
    await processMailQueue(); // proveedor caído: queda pendiente con su cuerpo
    expect((await queue(o.email))[0]).toMatchObject({ state: "pending" });
    expect((await queue(o.email))[0].body).toContain("TOKEN-SECRETO");
    const other = to();
    await enqueue(other, "verification"); // el correo de OTRA persona no se toca
    await deleteAccount(o.userId);
    const row = (await queue(o.email))[0];
    expect(row).toMatchObject({ state: "expired", body: null, last_error: "account_deleted" });
    // el proveedor se recupera: ya no hay nada que enviar a esa dirección
    mode = "ok";
    calls.length = 0;
    setClock(new Date(Date.now() + 10 * MIN));
    await processMailQueue();
    expect(calls.filter((m) => m.to === o.email)).toHaveLength(0);
    expect(calls.filter((m) => m.to === other)).toHaveLength(1); // el de la otra persona sí salió
  });
});

describe("F11 · un envío cuyo último intento murió no queda 'sending' hasta expirar", () => {
  it("lease vencido con intentos agotados → 'failed' explícito, sin cuerpo, contado en el reporte y sin llamar al proveedor", async () => {
    const email = to();
    const calls: Msg[] = [];
    setMailTransportForTests(async (m) => { calls.push(m); return { status: "sent" }; });
    await sql(
      `insert into outbound_mail(kind, to_email, user_id, subject, body, state, attempts, lease_until, expires_at)
       values ('password_reset', $1, $3, 'Asunto', 'cuerpo con enlace', 'sending', $2, now() - interval '1 minute', now() + interval '1 hour')`,
      [email, OPS.mailMaxAttempts, await userFor(email)],
    );
    expect(await processMailQueue()).toMatchObject({ claimed: 0, permanentlyFailed: 1 });
    expect((await queue(email))[0]).toMatchObject({ state: "failed", body: null, last_error: "attempts_exhausted" });
    expect(calls).toHaveLength(0);
    expect(await processMailQueue()).toMatchObject({ permanentlyFailed: 0 }); // idempotente
  });
});
