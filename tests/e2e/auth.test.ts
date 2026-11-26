import { describe, expect, it } from "vitest";
import { Browser, PW, login, mails, registerVerified, signUp, sql, uniq, waitMail, linkIn } from "./browser";

const codeOf = async (r: Response) => ((await r.json().catch(() => ({}))) as { code?: string }).code;

describe("registro, verificación y sesión (Better Auth real sobre PostgreSQL real)", () => {
  it("exige aceptar términos y contraseña de 10+ caracteres", async () => {
    const b = new Browser();
    const r1 = await b.req("/api/auth/sign-up/email", { json: { email: uniq(), password: PW } });
    expect(r1.status).toBe(400);
    expect(await codeOf(r1)).toBe("TERMS_REQUIRED");
    const r2 = await signUp(b, uniq(), "corta");
    expect(r2.status).toBe(400);
  });

  it("B05: el registro responde igual exista o no el correo, y el inicio de sesión igual para correo inexistente o contraseña mala", async () => {
    const email = uniq();
    const a = await signUp(new Browser(), email);
    const again = await signUp(new Browser(), email);
    expect(again.status).toBe(a.status);
    const A = (await a.json()) as Record<string, unknown>, B = (await again.json()) as Record<string, unknown>;
    expect(Object.keys(B).sort()).toEqual(Object.keys(A).sort());
    const known = await login(new Browser(), email, "Otra-contrasena-123");
    const unknown = await login(new Browser(), uniq(), "Otra-contrasena-123");
    expect(known.status).toBe(unknown.status);
    expect(await codeOf(known)).toBe(await codeOf(unknown));
  });

  it("sin verificar no se entra; con el enlace del correo se entra, con cookie HttpOnly y SameSite, y nace un espacio con prueba", async () => {
    const b = new Browser();
    const email = uniq();
    await signUp(b, email);
    const early = await login(b, email);
    expect(early.status).toBeGreaterThanOrEqual(400);
    expect(b.cookie("vb.session_token")).toBeUndefined();
    const m = await waitMail(email, "Confirma");
    const url = new URL(linkIn(m.text));
    const v = await b.req(url.pathname + url.search);
    expect(v.status).toBeLessThan(400);
    const c = b.cookie("vb.session_token")!;
    expect(c).toBeTruthy();
    expect(c.attrs).toMatch(/HttpOnly/i);
    expect(c.attrs).toMatch(/SameSite=Lax/i);
    expect(c.path).toBe("/");
    const home = await b.page("/app");
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("Tu espacio");
    const ws = await sql("select w.id from workspaces w join \"user\" u on u.id = w.owner_user_id where u.email = $1", [email]);
    expect(ws).toHaveLength(1);
    expect((await sql("select kind from access_periods where workspace_id = $1", [ws[0].id])).map((r) => r.kind)).toEqual(["trial"]);
    expect((await sql("select kind, version from consents c join \"user\" u on u.id = c.user_id where u.email = $1 order by kind", [email])).map((r) => r.kind)).toEqual(["privacy", "terms"]);
  });

  it("/app sin sesión redirige a /entrar", async () => {
    const r = await new Browser().req("/app");
    expect(r.status).toBe(307);
    expect(new URL(r.headers.get("location")!, "http://x").pathname).toBe("/entrar");
  });

  it("cerrar sesión invalida la cookie", async () => {
    const { b } = await registerVerified();
    expect((await b.page("/app")).status).toBe(200);
    expect((await b.req("/api/auth/sign-out", { json: {} })).status).toBe(200);
    const after = await b.req("/app");
    expect(after.status).toBe(307);
  });
});

describe("recuperación y cambio de contraseña (B03, B04, B12)", () => {
  it("la solicitud responde igual exista o no el correo; solo el existente recibe correo", async () => {
    const { email } = await registerVerified();
    const ghost = uniq();
    const r1 = await new Browser().req("/api/auth/request-password-reset", { json: { email, redirectTo: "/restablecer" } });
    const r2 = await new Browser().req("/api/auth/request-password-reset", { json: { email: ghost, redirectTo: "/restablecer" } });
    expect(r1.status).toBe(r2.status);
    expect(await r1.json()).toEqual(await r2.json());
    await waitMail(email, "Restablece");
    await new Promise((r) => setTimeout(r, 400));
    expect(mails(ghost)).toHaveLength(0);
  });

  it("el enlace sirve una sola vez, cierra las sesiones anteriores y la contraseña vieja deja de valer", async () => {
    const { b: old, email } = await registerVerified();
    expect((await old.page("/app")).status).toBe(200);
    const other = new Browser();
    await other.req("/api/auth/request-password-reset", { json: { email, redirectTo: "/restablecer" } });
    const m = await waitMail(email, "Restablece");
    const link = new URL(linkIn(m.text));
    // el enlace pasa por Better Auth y aterriza en /restablecer?token=...
    const hop = await other.req(link.pathname + link.search);
    expect(hop.status).toBe(302);
    const token = new URL(hop.headers.get("location")!, "http://x").searchParams.get("token")!;
    expect(token.length).toBeGreaterThan(10);
    const NEW = "Nueva-contrasena-456";
    expect((await other.req("/api/auth/reset-password", { json: { newPassword: NEW, token } })).status).toBe(200);
    expect((await other.req("/api/auth/reset-password", { json: { newPassword: "Otra-cosa-789-x", token } })).status).toBeGreaterThanOrEqual(400); // un solo uso
    expect((await old.req("/app")).status).toBe(307); // sesión anterior revocada
    expect((await login(new Browser(), email, PW)).status).toBeGreaterThanOrEqual(400);
    expect((await login(new Browser(), email, NEW)).status).toBe(200);
  });

  it("un token inventado o vencido no sirve", async () => {
    const r = await new Browser().req("/api/auth/reset-password", { json: { newPassword: "Nueva-contrasena-456", token: "inventado" } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    const { email } = await registerVerified();
    const b = new Browser();
    await b.req("/api/auth/request-password-reset", { json: { email, redirectTo: "/restablecer" } });
    const m = await waitMail(email, "Restablece");
    const hop = await b.req(new URL(linkIn(m.text)).pathname + new URL(linkIn(m.text)).search);
    const token = new URL(hop.headers.get("location")!, "http://x").searchParams.get("token")!;
    await sql("update verification set \"expiresAt\" = now() - interval '1 minute' where identifier like 'reset-password:%'");
    expect((await b.req("/api/auth/reset-password", { json: { newPassword: "Nueva-contrasena-456", token } })).status).toBeGreaterThanOrEqual(400);
  });

  it("cambiar la contraseña cierra las otras sesiones aunque el cliente pida no hacerlo", async () => {
    const { b: first, email, password } = await registerVerified();
    const second = new Browser();
    expect((await login(second, email, password)).status).toBe(200);
    expect((await second.page("/app")).status).toBe(200);
    const r = await first.req("/api/auth/change-password", { json: { currentPassword: password, newPassword: "Cambiada-contrasena-9", revokeOtherSessions: false } });
    expect(r.status).toBe(200);
    expect((await second.req("/app")).status).toBe(307); // la otra sesión murió
    expect((await first.req("/app")).status).toBe(200); // la actual sigue
  });

  it("B12: límite por cuenta: un tercero no puede llenar la bandeja de la víctima con correos de recuperación", async () => {
    const { email } = await registerVerified();
    for (let i = 0; i < 6; i++) {
      const r = await new Browser().req("/api/auth/request-password-reset", { json: { email, redirectTo: "/restablecer" } }); // cada una desde otro origen
      expect(r.status).toBe(200); // respuesta uniforme siempre
    }
    await new Promise((r) => setTimeout(r, 800));
    expect(mails(email).filter((m) => m.subject.includes("Restablece")).length).toBe(3);
  });

  it("B12: límite por origen en el endpoint de recuperación", async () => {
    const b = new Browser();
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await b.req("/api/auth/request-password-reset", { json: { email: uniq(), redirectTo: "/restablecer" } })).status);
    expect(codes.slice(0, 5).every((c) => c === 200)).toBe(true);
    expect(codes.slice(5).every((c) => c === 429)).toBe(true);
  });
});

describe("B17: bloqueo progresivo por intentos fallidos sin permitir bloquear a la víctima", () => {
  it("5 fallos bloquean ese origen+correo (incluso con la contraseña correcta); la víctima desde otro origen entra", async () => {
    const { email, password } = await registerVerified();
    const attacker = new Browser();
    for (let i = 0; i < 5; i++) expect((await login(attacker, email, "mala-contrasena-" + i)).status).toBe(401);
    const locked = await login(attacker, email, password);
    expect(locked.status).toBe(429);
    expect(await codeOf(locked)).toBe("LOGIN_LOCKED");
    const victim = new Browser();
    expect((await login(victim, email, password)).status).toBe(200);
    expect((await sql("select count(*)::int n from security_events where kind in ('login_failed','login_locked')"))[0].n).toBeGreaterThanOrEqual(6);
  });
});

describe("endpoints de Better Auth no usados deben estar inactivos", () => {
  it("delete-user y change-email no están habilitados (la eliminación pasa por nuestro flujo con reautenticación)", async () => {
    const { b, email } = await registerVerified();
    const del = await b.req("/api/auth/delete-user", { json: { password: PW } });
    expect(del.status).toBeGreaterThanOrEqual(400);
    const ch = await b.req("/api/auth/change-email", { json: { newEmail: uniq() } });
    expect(ch.status).toBeGreaterThanOrEqual(400);
    expect((await sql('select count(*)::int n from "user" where email = $1', [email]))[0].n).toBe(1);
    expect((await b.page("/app")).status).toBe(200);
  });
});
