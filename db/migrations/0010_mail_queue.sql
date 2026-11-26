-- 0010 (R9): cola durable de correo transaccional (verificación y recuperación). Una tarea persistida, un worker con
-- reintentos acotados y fallos visibles. El cuerpo contiene el enlace con el token: se borra al enviarse o expirar.
create table outbound_mail (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('verification', 'password_reset')),
  to_email text not null,
  subject text not null,
  body text,
  state text not null default 'pending' check (state in ('pending', 'sending', 'sent', 'stored', 'failed', 'expired')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  expires_at timestamptz not null,
  last_error text,
  accepted_at timestamptz,          -- el proveedor aceptó el mensaje: NO implica entrega ni lectura
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index outbound_mail_due_idx on outbound_mail (state, next_attempt_at);
create index outbound_mail_recent_idx on outbound_mail (to_email, kind, created_at);
select vb_lock_table('outbound_mail');
select vb_lock_functions();
