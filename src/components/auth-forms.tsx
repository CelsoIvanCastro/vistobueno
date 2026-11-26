"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import { ERRORS } from "@/lib/copy";

type Res = { ok: boolean; status: number; data: { code?: string; message?: string } | null; retryAfter: number | null };
async function post(path: string, payload: object): Promise<Res> {
  const r = await fetch(`/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), credentials: "same-origin" });
  let data = null;
  try { data = await r.json(); } catch { /* sin cuerpo o no es JSON */ }
  const ra = Number(r.headers.get("x-retry-after"));
  return { ok: r.ok, status: r.status, data, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null };
}
// Una respuesta solo cuenta como "solicitud aceptada" si es 2xx Y trae un cuerpo JSON de objeto: un 200 sin cuerpo o con
// HTML (una página de error de un proxy, por ejemplo) NO se presenta como éxito.
const accepted = (r: Res) => r.ok && r.data !== null && typeof r.data === "object";
const message = (r: Res) => {
  if (r.status === 429) {
    const min = r.retryAfter ? Math.max(1, Math.ceil(r.retryAfter / 60)) : null;
    return `Demasiadas solicitudes.${min ? ` Espera ${min} minuto${min === 1 ? "" : "s"}` : " Espera unos minutos"} e inténtalo de nuevo.`;
  }
  const known = ERRORS[r.data?.code ?? ""];
  if (known) return known;
  if (r.ok) return "La respuesta del servicio no fue la esperada, así que no sabemos si se registró tu solicitud. Inténtalo de nuevo en un momento.";
  return r.status >= 500 ? "El servicio no pudo recibir tu solicitud y no se envió nada. Inténtalo de nuevo en un momento." : "No se pudo completar. Revisa los datos e inténtalo de nuevo.";
};

function useForm(run: (f: FormData) => Promise<{ done?: string; error?: string }>) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const r = await run(new FormData(e.currentTarget));
      if (r.error) setMsg({ kind: "error", text: r.error });
      else if (r.done) setMsg({ kind: "ok", text: r.done });
    } catch {
      setMsg({ kind: "error", text: "No hay conexión. Inténtalo de nuevo." });
    } finally { setBusy(false); }
  };
  return { busy, msg, onSubmit };
}

function Shell({ form, busy, msg, children, submit }: { form: ReturnType<typeof useForm>; busy: boolean; msg: ReturnType<typeof useForm>["msg"]; children: ReactNode; submit: string }) {
  return (
    <form onSubmit={form.onSubmit} className="space-y-4" noValidate={false} aria-busy={busy}>
      {children}
      <div aria-live="polite">
        {msg?.kind === "error" && <p role="alert" className="rounded-lg border border-danger bg-danger-bg p-3 text-danger"><strong>No se pudo. </strong>{msg.text}</p>}
        {msg?.kind === "ok" && <p role="status" className="rounded-lg border border-ok bg-ok-bg p-3 text-ok">{msg.text}</p>}
      </div>
      <button className="btn btn-primary w-full" disabled={busy}>{busy ? "Enviando…" : submit}</button>
    </form>
  );
}

const Email = ({ id = "email" }: { id?: string }) => (
  <div><label className="label" htmlFor={id}>Correo electrónico</label>
    <input className="field" id={id} name="email" type="email" autoComplete="email" required maxLength={254} /></div>
);
const Password = ({ id = "password", label = "Contraseña", autoComplete = "current-password", hint }: { id?: string; label?: string; autoComplete?: string; hint?: string }) => (
  <div><label className="label" htmlFor={id}>{label}</label>
    <input className="field" id={id} name={id} type="password" autoComplete={autoComplete} required minLength={autoComplete === "new-password" ? 10 : 1} maxLength={128} aria-describedby={hint ? `${id}-hint` : undefined} />
    {hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}</div>
);
const NEW_PW = "Mínimo 10 caracteres. No cambiamos ni recortamos tu contraseña.";

export function RegisterForm() {
  const f = useForm(async (d) => {
    const r = await post("/sign-up/email", { email: d.get("email"), password: d.get("password"), acceptTerms: d.get("terms") === "on", callbackURL: "/app" });
    if (!accepted(r)) return { error: message(r) };
    // Misma respuesta exista o no el correo (no revelamos qué correos tienen cuenta) y SIN afirmar un envío:
    // la solicitud quedó recibida y el correo se prepara; no podemos confirmar aquí que llegó.
    return { done: "Recibimos tu solicitud. Si el correo puede recibir mensajes, estamos preparando el enlace para confirmarlo; suele tardar unos minutos (revisa también el correo no deseado) y no podemos confirmar desde aquí que haya llegado. Si no aparece en 15 minutos, pide un reenvío. Al confirmar empieza tu prueba." };
  });
  return (
    <Shell form={f} busy={f.busy} msg={f.msg} submit="Crear cuenta y empezar la prueba">
      <Email />
      <Password id="password" label="Contraseña" autoComplete="new-password" hint={NEW_PW} />
      <div className="flex items-start gap-3">
        <input id="terms" name="terms" type="checkbox" required className="mt-1 h-5 w-5 shrink-0 accent-ink" />
        <label htmlFor="terms" className="text-sm">Acepto los <a className="link" href="/legal/terminos" target="_blank" rel="noopener">Términos del servicio</a> y reconozco haber leído el <a className="link" href="/legal/privacidad" target="_blank" rel="noopener">Aviso de privacidad</a>. Soy mayor de edad.</label>
      </div>
    </Shell>
  );
}

export function LoginForm({ next }: { next: string }) {
  const f = useForm(async (d) => {
    const r = await post("/sign-in/email", { email: d.get("email"), password: d.get("password") });
    if (!r.ok) return { error: message(r) };
    window.location.assign(next);
    return { done: "Entrando…" };
  });
  return (
    <Shell form={f} busy={f.busy} msg={f.msg} submit="Entrar">
      <Email /><Password />
    </Shell>
  );
}

export function ForgotForm() {
  const f = useForm(async (d) => {
    const r = await post("/request-password-reset", { email: d.get("email"), redirectTo: "/restablecer" });
    if (!accepted(r)) return { error: message(r) }; // 429, otros 4xx/5xx y cuerpos inesperados NO se muestran como éxito
    return { done: "Recibimos tu solicitud. Si ese correo tiene una cuenta, estamos preparando un enlace para elegir una contraseña nueva (vence en 1 hora y sirve una sola vez); no podemos confirmar desde aquí que haya llegado. Si no aparece en unos minutos, vuelve a pedirlo." };
  });
  return (<Shell form={f} busy={f.busy} msg={f.msg} submit="Enviar enlace"><Email /></Shell>);
}

export function ResendForm() {
  const f = useForm(async (d) => {
    const r = await post("/send-verification-email", { email: d.get("email"), callbackURL: "/app" });
    if (!accepted(r)) return { error: message(r) };
    return { done: "Recibimos tu solicitud. Si ese correo tiene una cuenta pendiente de confirmar, estamos preparando un nuevo enlace; no podemos confirmar desde aquí que haya llegado. Puedes pedir otro en unos minutos si hace falta." };
  });
  return (<Shell form={f} busy={f.busy} msg={f.msg} submit="Pedir reenvío"><Email /></Shell>);
}

export function ResetForm({ token }: { token: string }) {
  const f = useForm(async (d) => {
    const r = await post("/reset-password", { newPassword: d.get("password"), token });
    if (!r.ok) return { error: message(r) };
    return { done: "Contraseña actualizada y sesiones anteriores cerradas. Ya puedes entrar." };
  });
  return (<Shell form={f} busy={f.busy} msg={f.msg} submit="Guardar contraseña nueva"><Password id="password" label="Contraseña nueva" autoComplete="new-password" hint={NEW_PW} /></Shell>);
}

export function ChangePasswordForm() {
  const f = useForm(async (d) => {
    const r = await post("/change-password", { currentPassword: d.get("current"), newPassword: d.get("password"), revokeOtherSessions: true });
    if (!r.ok) return { error: message(r) };
    return { done: "Contraseña actualizada. Se cerraron tus otras sesiones." };
  });
  return (
    <Shell form={f} busy={f.busy} msg={f.msg} submit="Cambiar contraseña">
      <Password id="current" label="Contraseña actual" />
      <Password id="password" label="Contraseña nueva" autoComplete="new-password" hint={NEW_PW} />
    </Shell>
  );
}

export function SignOutButton() {
  return (
    <button className="btn btn-quiet" onClick={async () => {
      await post("/sign-out", {});
      // recarga completa a propósito: descarta todo el estado de la sesión cerrada
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    }}>Cerrar sesión</button>
  );
}
