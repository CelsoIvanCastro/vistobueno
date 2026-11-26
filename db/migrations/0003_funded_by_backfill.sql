-- 0003: los periodos pagados anteriores a 0002 reciben su pago financiador (el primer pago aprobado de su orden,
-- que es el que concedió el periodo) y desde ahora todo periodo pagado debe tener uno: la revocación exige coincidencia exacta.
update access_periods p set funded_by_payment = (
  select pay.provider_payment_id from payments pay
   where pay.order_id = p.order_id and pay.status in ('approved', 'refunded', 'charged_back')
   order by pay.created_at limit 1)
 where p.kind = 'paid' and p.funded_by_payment is null;
alter table access_periods
  add constraint access_periods_paid_has_funder check (kind <> 'paid' or funded_by_payment is not null);
