-- VistoBueno 0001: esquema inicial.
-- Compatible con PostgreSQL de Supabase y con PostgreSQL común. Todo el acceso de la
-- aplicación es desde el servidor con el rol vb_app (mínimo privilegio). anon/authenticated
-- (API de datos de Supabase) no reciben ningún privilegio.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'vb_app') then create role vb_app nologin; end if;
end $$;

-- ───────────── Autenticación (esquema de Better Auth 1.7, generado con su compilador) ─────────────
create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" boolean not null, "image" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);
create table "session" ("id" text not null primary key, "expiresAt" timestamptz not null, "token" text not null unique, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);
create table "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null);
create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
create index "session_userId_idx" on "session" ("userId");
create index "account_userId_idx" on "account" ("userId");
create index "verification_identifier_idx" on "verification" ("identifier");

-- ───────────── Reloj controlable (solo lo fija el servidor en desarrollo/pruebas) ─────────────
create function vb_now() returns timestamptz language sql stable as
$$ select coalesce(nullif(current_setting('vb.now', true), '')::timestamptz, now()) $$;

-- ───────────── Límites por nivel (única fuente de verdad en base de datos) ─────────────
-- 1 MB = 1048576 bytes (MiB). 100 MB = 104857600; 2 GB = 2147483648.
create table plan_limits (
  tier text primary key check (tier in ('trial', 'paid')),
  max_projects int not null check (max_projects > 0),
  max_pieces int not null check (max_pieces > 0),
  max_bytes bigint not null check (max_bytes > 0),
  max_versions int not null check (max_versions > 0)
);
insert into plan_limits values ('trial', 1, 20, 104857600, 20), ('paid', 5, 100, 2147483648, 20);

-- ───────────── Espacios, órdenes y acceso ─────────────
create table workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_user_id text not null unique references "user" (id) on delete cascade,
  name text not null default 'Mi espacio' check (char_length(name) between 1 and 80),
  storage_bytes bigint not null default 0 check (storage_bytes >= 0),
  retention_notice_at timestamptz,
  created_at timestamptz not null default now()
);

-- Las órdenes y pagos se conservan al eliminar la cuenta (obligaciones contables; plazo pendiente de definir).
create table orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces (id) on delete set null,
  owner_user_id text,
  amount_cents int not null check (amount_cents > 0),
  currency text not null check (currency = 'MXN'),
  access_days int not null check (access_days > 0),
  environment text not null check (environment in ('test', 'live')),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled', 'refunded', 'charged_back')),
  preference_id text,
  init_point text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index orders_workspace_idx on orders (workspace_id);

create table payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders (id),
  provider_payment_id text not null unique,
  status text not null
    check (status in ('pending', 'approved', 'rejected', 'cancelled', 'refunded', 'charged_back')),
  amount_cents int not null,
  currency text not null,
  collector_id text not null,
  live_mode boolean not null,
  provider_updated_at timestamptz,
  needs_review boolean not null default false,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payments_order_idx on payments (order_id);

create table payment_events (
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  event_key text not null,
  provider_payment_id text,
  order_id uuid references orders (id),
  outcome text not null,
  detail jsonb not null default '{}'
);
create index payment_events_key_idx on payment_events (event_key);

create table access_periods (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  kind text not null check (kind in ('trial', 'paid')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  order_id uuid unique references orders (id),   -- un periodo por orden: webhook repetido no suma días
  paid_at timestamptz,
  pieces_used int not null default 0 check (pieces_used >= 0),
  revoked_at timestamptz,
  revoked_reason text,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check ((kind = 'trial' and order_id is null) or (kind = 'paid' and order_id is not null and paid_at is not null))
);
create unique index access_periods_one_trial on access_periods (workspace_id) where kind = 'trial';
create index access_periods_ws_idx on access_periods (workspace_id, ends_at);

create function vb_tier(ws uuid) returns text language sql stable as $$
  select case
    when exists (select 1 from access_periods p where p.workspace_id = ws and p.kind = 'paid'
                 and p.revoked_at is null and p.ends_at > vb_now()) then 'paid'
    when exists (select 1 from access_periods p where p.workspace_id = ws and p.kind = 'trial'
                 and p.revoked_at is null and p.ends_at > vb_now()) then 'trial'
    else 'expired' end
$$;

-- ───────────── Almacenamiento (la fila nace "reserved"; cuenta bytes desde la reserva) ─────────────
create table storage_objects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,            -- sin FK: sobrevive para limpiar archivos tras borrar la cuenta
  storage_key text not null unique,
  bytes bigint not null check (bytes > 0),
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  width int,
  height int,
  status text not null default 'reserved' check (status in ('reserved', 'ready', 'pending_delete')),
  created_at timestamptz not null default now()
);
create index storage_objects_ws_idx on storage_objects (workspace_id, status);

-- ───────────── Proyectos, piezas y versiones ─────────────
create table projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  is_example boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, workspace_id)
);
create unique index projects_one_example on projects (workspace_id) where is_example;
create index projects_ws_idx on projects (workspace_id);

create table pieces (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  title text not null check (char_length(title) between 1 and 120),
  internal_notes text not null default '' check (char_length(internal_notes) <= 2000),
  quota_period_id uuid references access_periods (id) on delete set null,
  counts_toward_quota boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (project_id, workspace_id) references projects (id, workspace_id) on delete cascade,
  unique (id, workspace_id)
);
create index pieces_project_idx on pieces (project_id);

create table piece_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  piece_id uuid not null,
  version_no int not null check (version_no >= 1),
  body text not null default '' check (char_length(body) <= 5000),
  alt_text text not null default '' check (char_length(alt_text) <= 300),
  image_object_id uuid references storage_objects (id),
  state text not null default 'draft' check (state in ('draft', 'published')),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (piece_id, workspace_id) references pieces (id, workspace_id) on delete cascade,
  unique (piece_id, version_no),
  unique (id, piece_id),
  check (state = 'draft' or published_at is not null),
  check (body <> '' or image_object_id is not null)
);
create unique index piece_versions_one_draft on piece_versions (piece_id) where state = 'draft';
create index piece_versions_image_idx on piece_versions (image_object_id);

-- ───────────── Enlaces de revisión y sesiones de revisor ─────────────
create table review_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (project_id, workspace_id) references projects (id, workspace_id) on delete cascade
);
create index review_links_project_idx on review_links (project_id);

create table review_sessions (
  id uuid primary key default gen_random_uuid(),
  secret_hash bytea not null unique,
  link_id uuid not null references review_links (id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) between 1 and 60),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index review_sessions_link_idx on review_sessions (link_id);

-- ───────────── Comentarios y decisiones (siempre ligados a una versión exacta) ─────────────
create table comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  piece_id uuid not null,
  version_id uuid not null,
  parent_id uuid references comments (id) on delete cascade,
  author_kind text not null check (author_kind in ('owner', 'reviewer')),
  author_name text not null check (char_length(author_name) between 1 and 60),
  review_session_id uuid,
  body text not null check (char_length(body) between 1 and 2000),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (version_id, piece_id) references piece_versions (id, piece_id) on delete cascade,
  foreign key (piece_id, workspace_id) references pieces (id, workspace_id) on delete cascade
);
create index comments_version_idx on comments (version_id, created_at);

create table decisions (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  piece_id uuid not null,
  version_id uuid not null,
  decision text not null check (decision in ('approved', 'changes_requested')),
  reviewer_name text not null check (char_length(reviewer_name) between 1 and 60),
  review_session_id uuid,
  comment_id uuid references comments (id),
  created_at timestamptz not null default now(),
  foreign key (version_id, piece_id) references piece_versions (id, piece_id) on delete cascade,
  foreign key (piece_id, workspace_id) references pieces (id, workspace_id) on delete cascade,
  check (decision <> 'changes_requested' or comment_id is not null)
);
create index decisions_version_idx on decisions (version_id, id desc);

-- ───────────── Soporte, reembolsos, consentimientos, eventos ─────────────
create table support_tickets (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique default ('VB-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  subject text not null check (char_length(subject) between 1 and 120),
  body text not null check (char_length(body) between 1 and 4000),
  status text not null default 'open' check (status in ('open', 'answered', 'closed')),
  mail_status text not null default 'stored' check (mail_status in ('stored', 'sent', 'failed')),
  created_at timestamptz not null default now()
);

create table refund_requests (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique default ('RF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  order_id uuid not null references orders (id),
  workspace_id uuid references workspaces (id) on delete set null,
  reason text not null check (char_length(reason) between 1 and 2000),
  status text not null default 'requested'
    check (status in ('requested', 'under_review', 'approved', 'rejected', 'refunded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index refund_requests_one_open on refund_requests (order_id) where status in ('requested', 'under_review');

create table consents (
  user_id text not null references "user" (id) on delete cascade,
  kind text not null check (kind in ('terms', 'privacy')),
  version text not null,
  accepted_at timestamptz not null default now(),
  primary key (user_id, kind, version)
);

create table analytics_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  name text not null check (name in ('trial_started', 'first_project', 'first_review', 'first_payment', 'active_day')),
  day date not null default '1970-01-01',
  created_at timestamptz not null default now(),
  unique (workspace_id, name, day)
);

create table security_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null,
  correlation_id text,
  user_id text,
  ip_hash text,
  detail jsonb not null default '{}'
);
create index security_events_at_idx on security_events (at);

create table login_throttle (
  key text primary key,
  failures int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

create table rate_limits (
  key text not null,
  window_start timestamptz not null,
  count int not null default 0,
  primary key (key, window_start)
);

create table account_deletions (
  id uuid primary key default gen_random_uuid(),
  requested_at timestamptz not null default now(),
  content_deleted_at timestamptz,
  files_deleted_at timestamptz
);

-- ───────────── Reglas en base de datos: acceso, límites atómicos, inmutabilidad ─────────────
create function vb_require_access() returns trigger language plpgsql as $$
begin
  if vb_tier(new.workspace_id) = 'expired' then
    raise exception 'access_expired' using errcode = 'VB001';
  end if;
  return new;
end $$;

create function vb_limit_projects() returns trigger language plpgsql as $$
declare lim plan_limits%rowtype; n int;
begin
  if new.is_example or new.archived_at is not null then return new; end if;
  if tg_op = 'UPDATE' and not (old.archived_at is not null and new.archived_at is null) then return new; end if;
  perform 1 from workspaces where id = new.workspace_id for update;
  select * into lim from plan_limits where tier = vb_tier(new.workspace_id);
  if not found then raise exception 'access_expired' using errcode = 'VB001'; end if;
  select count(*) into n from projects
   where workspace_id = new.workspace_id and archived_at is null and not is_example and id <> new.id;
  if n >= lim.max_projects then raise exception 'limit_projects' using errcode = 'VB001'; end if;
  return new;
end $$;

create function vb_limit_pieces() returns trigger language plpgsql as $$
declare lim plan_limits%rowtype; per access_periods%rowtype; ex boolean; t text;
begin
  perform 1 from workspaces where id = new.workspace_id for update;
  select is_example into ex from projects where id = new.project_id;
  if ex then new.counts_toward_quota := false; new.quota_period_id := null; return new; end if;
  t := vb_tier(new.workspace_id);
  select * into lim from plan_limits where tier = t;
  if not found then raise exception 'access_expired' using errcode = 'VB001'; end if;
  select * into per from access_periods
   where workspace_id = new.workspace_id and kind = t and revoked_at is null and ends_at > vb_now()
   order by starts_at limit 1 for update;
  if per.pieces_used >= lim.max_pieces then raise exception 'limit_pieces' using errcode = 'VB001'; end if;
  update access_periods set pieces_used = pieces_used + 1 where id = per.id;
  new.quota_period_id := per.id;
  new.counts_toward_quota := true;
  return new;
end $$;

create function vb_limit_versions() returns trigger language plpgsql as $$
declare lim plan_limits%rowtype; n int;
begin
  perform 1 from pieces where id = new.piece_id for update;
  select * into lim from plan_limits where tier = vb_tier(new.workspace_id);
  if not found then raise exception 'access_expired' using errcode = 'VB001'; end if;
  select count(*) into n from piece_versions where piece_id = new.piece_id;
  if n >= lim.max_versions then raise exception 'limit_versions' using errcode = 'VB001'; end if;
  return new;
end $$;

create function vb_guard_versions() returns trigger language plpgsql as $$
begin
  if old.state = 'published' then raise exception 'version_immutable' using errcode = 'VB001'; end if;
  if vb_tier(new.workspace_id) = 'expired' then raise exception 'access_expired' using errcode = 'VB001'; end if;
  return new;
end $$;

create function vb_limit_storage() returns trigger language plpgsql as $$
declare w workspaces%rowtype; lim plan_limits%rowtype;
begin
  select * into w from workspaces where id = new.workspace_id for update;
  if not found then raise exception 'workspace_missing' using errcode = 'VB001'; end if;
  select * into lim from plan_limits where tier = vb_tier(new.workspace_id);
  if not found then raise exception 'access_expired' using errcode = 'VB001'; end if;
  if w.storage_bytes + new.bytes > lim.max_bytes then raise exception 'limit_storage' using errcode = 'VB001'; end if;
  update workspaces set storage_bytes = storage_bytes + new.bytes where id = new.workspace_id;
  return new;
end $$;

create function vb_release_storage() returns trigger language plpgsql as $$
begin
  update workspaces set storage_bytes = greatest(0, storage_bytes - old.bytes) where id = old.workspace_id;
  return old;
end $$;

create function vb_no_update() returns trigger language plpgsql as $$
begin raise exception 'immutable_record' using errcode = 'VB001'; end $$;

create function vb_comment_guard() returns trigger language plpgsql as $$
begin
  if (new.id, new.workspace_id, new.piece_id, new.version_id, new.parent_id, new.author_kind,
      new.author_name, new.review_session_id, new.body, new.created_at)
     is distinct from
     (old.id, old.workspace_id, old.piece_id, old.version_id, old.parent_id, old.author_kind,
      old.author_name, old.review_session_id, old.body, old.created_at) then
    raise exception 'immutable_record' using errcode = 'VB001';
  end if;
  return new;
end $$;

create trigger a_access before insert on projects for each row execute function vb_require_access();
create trigger b_limit before insert or update on projects for each row execute function vb_limit_projects();
create trigger a_access before insert on pieces for each row execute function vb_require_access();
create trigger b_limit before insert on pieces for each row execute function vb_limit_pieces();
create trigger a_access before insert on piece_versions for each row execute function vb_require_access();
create trigger b_limit before insert on piece_versions for each row execute function vb_limit_versions();
create trigger c_guard before update on piece_versions for each row execute function vb_guard_versions();
create trigger a_access before insert on comments for each row execute function vb_require_access();
create trigger c_guard before update on comments for each row execute function vb_comment_guard();
create trigger a_access before insert on decisions for each row execute function vb_require_access();
create trigger a_access before insert on review_links for each row execute function vb_require_access();
create trigger a_access before insert on storage_objects for each row execute function vb_require_access();
create trigger b_limit before insert on storage_objects for each row execute function vb_limit_storage();
create trigger c_release after delete on storage_objects for each row execute function vb_release_storage();
create trigger no_update before update on decisions for each row execute function vb_no_update();
create trigger no_update before update on payment_events for each row execute function vb_no_update();
create trigger no_update before update on security_events for each row execute function vb_no_update();
create trigger no_update before update on analytics_events for each row execute function vb_no_update();

-- ───────────── Privilegios mínimos y RLS ─────────────
-- RLS activo en todas las tablas; anon/authenticated no reciben privilegios ni políticas
-- (la aplicación no usa la API de datos). vb_app tiene política explícita y privilegios acotados.
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
    execute format('revoke all on public.%I from anon, authenticated', t.tablename);
    execute format('create policy app_all on public.%I for all to vb_app using (true) with check (true)', t.tablename);
  end loop;
end $$;

grant usage on schema public to vb_app;
grant select, insert, update, delete on all tables in schema public to vb_app;
grant usage, select on all sequences in schema public to vb_app;
-- Historial inmutable: sin UPDATE; sin DELETE directo donde no hace falta (la cascada de borrado de cuenta corre como propietario).
revoke update on decisions, payment_events, security_events, analytics_events from vb_app;
revoke delete on decisions, payment_events from vb_app;
revoke all on plan_limits from vb_app;
grant select on plan_limits to vb_app;
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to vb_app;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;
