-- 0006 (R3): identidad de envío por acción del revisor. Distingue un reintento de transporte (mismo id, mismo
-- contenido: idempotente) de una acción nueva (id nuevo: se guarda), y rechaza el mismo id con otro contenido.
create table review_submissions (
  session_id uuid not null references review_sessions (id) on delete cascade,
  submission_id uuid not null,
  operation text not null check (operation in ('comment', 'decision')),
  version_id uuid not null references piece_versions (id) on delete cascade,
  payload_hash bytea not null,
  decision_id bigint references decisions (id) on delete set null,
  comment_id uuid references comments (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (session_id, submission_id)
);
select vb_lock_table('review_submissions');
revoke delete on review_submissions from vb_app; -- se borran en cascada con la sesión/versión
select vb_lock_functions();
