-- 0008 (R6/R7): la orden comercial se distingue de sus intentos de pago, y la conciliación avanza con una cola
-- persistente (próxima consulta, reintentos con espera creciente, arrendamiento por worker).
-- Un intento rechazado NO cierra la orden: sigue abierta hasta closes_at; después hay una ventana de vigilancia y luego 'expired'.
alter table orders drop constraint orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('pending', 'approved', 'rejected', 'cancelled', 'refunded', 'charged_back', 'expired'));
alter table orders
  add column closes_at timestamptz,
  add column reconcile_next_at timestamptz,
  add column reconcile_attempts int not null default 0,
  add column reconcile_lease_until timestamptz,
  add column reconcile_last_at timestamptz,
  add column reconcile_last_error text;

-- Valores iniciales seguros. closes_at = creación + 7 días (la ventana de pago que se aplica a las preferencias nuevas).
update orders set closes_at = created_at + interval '7 days' where closes_at is null;
-- Órdenes heredadas "rejected"/"cancelled" que aún están dentro de la ventana + vigilancia vuelven a ser consultables
-- (el rechazo era de UN intento). Las ya vencidas no se reabren.
update orders set status = 'pending' where status in ('rejected', 'cancelled') and now() < closes_at + interval '7 days'
   and exists (select 1 from payments p where p.order_id = orders.id) and not exists (select 1 from payments p where p.order_id = orders.id and p.status not in ('rejected', 'cancelled'));
update orders set reconcile_next_at = greatest(now(), created_at + interval '5 minutes') where status in ('pending', 'approved');
alter table orders alter column closes_at set not null;
alter table orders alter column closes_at set default (now() + interval '7 days');
alter table orders alter column reconcile_next_at set default (now() + interval '5 minutes');
create index orders_reconcile_idx on orders (reconcile_next_at, id) where status in ('pending', 'approved');
select vb_lock_functions();
