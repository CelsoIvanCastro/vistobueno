-- 0004 (R1): entorno de la base y procedencia verificable de los pagos.
-- Una base pertenece a UN entorno (development | production), declarado una sola vez por el procedimiento de
-- operación y nunca sobrescrito. La aplicación se niega a servir si su APP_ENV no coincide. Además, SQL solo
-- reconoce como beneficio los periodos cuya orden es válida para el entorno declarado (defensa en profundidad).

-- Utilidad: deja una tabla nueva con el mismo blindaje que las de 0001 (RLS, sin anon/authenticated, vb_app acotado).
create function vb_lock_table(t regclass) returns void language plpgsql as $$
begin
  execute format('alter table %s enable row level security', t);
  execute format('revoke all on %s from anon, authenticated', t);
  execute format('create policy app_all on %s for all to vb_app using (true) with check (true)', t);
  execute format('grant select, insert, update, delete on %s to vb_app', t);
end $$;
revoke all on function vb_lock_table(regclass) from public, anon, authenticated, vb_app;

-- Las funciones nuevas NO deben ser ejecutables por PUBLIC/anon/authenticated (PostgREST las expondría como RPC).
-- ALTER DEFAULT PRIVILEGES ... IN SCHEMA no puede quitar el EXECUTE implícito de PUBLIC, así que se hace de forma global
-- para el rol que migra y, además, cada migración llama a vb_lock_functions() al terminar.
alter default privileges revoke execute on functions from public;
create function vb_lock_functions() returns void language plpgsql as $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname not in ('vb_lock_table', 'vb_lock_functions') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to vb_app', f.sig);
  end loop;
end $$;
revoke all on function vb_lock_functions() from public, anon, authenticated, vb_app;

create table app_environment (
  singleton boolean primary key default true check (singleton),
  kind text not null check (kind in ('development', 'production')),
  declared_at timestamptz not null default now()
);
create function vb_env_guard() returns trigger language plpgsql as $$
begin raise exception 'environment_immutable' using errcode = 'VB001'; end $$;
create trigger no_change before update or delete on app_environment for each row execute function vb_env_guard();
select vb_lock_table('app_environment');
revoke insert, update, delete on app_environment from vb_app; -- la app solo lee; la declara el procedimiento de operación

-- Procedencia de órdenes y pagos. 'unknown' = no se puede afirmar (nunca gana permisos en producción).
alter table orders add column provider text not null default 'unknown' check (provider in ('mercadopago', 'dev', 'unknown'));
alter table payments add column provider text not null default 'unknown' check (provider in ('mercadopago', 'dev', 'unknown'));

-- Relleno conservador: solo se afirma 'mercadopago' si la orden fue 'live' Y todos sus pagos registrados fueron
-- verificados como live_mode. Todo lo demás queda 'unknown'. Nada se promueve por lo que digan las variables actuales.
update orders o set provider = 'mercadopago'
 where o.environment = 'live'
   and exists (select 1 from payments p where p.order_id = o.id and p.live_mode)
   and not exists (select 1 from payments p where p.order_id = o.id and not p.live_mode);
update payments p set provider = o.provider from orders o where o.id = p.order_id;

create function vb_order_provenance_guard() returns trigger language plpgsql as $$
begin
  if new.provider is distinct from old.provider or new.environment is distinct from old.environment then
    raise exception 'provenance_immutable' using errcode = 'VB001';
  end if;
  return new;
end $$;
create trigger b_provenance before update on orders for each row execute function vb_order_provenance_guard();

-- ¿Vale una orden (proveedor + modo) como origen de beneficios en el entorno declarado de ESTA base?
create function vb_order_allowed(p_provider text, p_environment text) returns boolean language sql stable as $$
  select case (select kind from app_environment limit 1)
    when 'production' then p_provider = 'mercadopago' and p_environment = 'live'
    when 'development' then p_environment = 'test'
    else false end
$$;

-- Periodos que realmente conceden acceso: no revocados y, si son pagados, con orden de procedencia válida.
create view valid_access_periods with (security_invoker = true) as
  select p.* from access_periods p left join orders o on o.id = p.order_id
   where p.revoked_at is null and (p.kind = 'trial' or (o.id is not null and vb_order_allowed(o.provider, o.environment)));
revoke all on valid_access_periods from public, anon, authenticated;
grant select on valid_access_periods to vb_app;

create or replace function vb_tier(ws uuid) returns text language sql stable as $$
  select case
    when exists (select 1 from valid_access_periods p where p.workspace_id = ws and p.kind = 'paid' and p.ends_at > vb_now()) then 'paid'
    when exists (select 1 from valid_access_periods p where p.workspace_id = ws and p.kind = 'trial' and p.ends_at > vb_now()) then 'trial'
    else 'expired' end
$$;

grant execute on function vb_order_allowed(text, text) to vb_app;
grant execute on function vb_tier(uuid) to vb_app;
select vb_lock_functions();
