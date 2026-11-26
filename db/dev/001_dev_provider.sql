-- SOLO DESARROLLO: pagos del simulador local. Nunca se aplica con APP_ENV=production.
create table dev_provider_payments (
  id bigint generated always as identity (start with 100000) primary key,
  order_id uuid not null,
  status text not null,
  amount_cents int not null,
  currency text not null,
  collector_id text not null,
  live_mode boolean not null default false,
  date_last_updated timestamptz not null default now()
);
alter table dev_provider_payments enable row level security;
revoke all on dev_provider_payments from anon, authenticated;
create policy app_all on dev_provider_payments for all to vb_app using (true) with check (true);
grant select, insert, update, delete on dev_provider_payments to vb_app;
grant usage, select on all sequences in schema public to vb_app;
