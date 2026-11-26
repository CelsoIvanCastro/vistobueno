-- 0002: correcciones de la revisión (Codex, 2-oct-2026).
-- (1) Un periodo pagado queda ligado al pago que lo financió: devolver un pago duplicado no retira el periodo legítimo.
-- (2) El proyecto de ejemplo no es una vía para eludir la cuota de piezas: solo admite sus 2 piezas de muestra.
alter table access_periods add column funded_by_payment text;

create or replace function vb_limit_pieces() returns trigger language plpgsql as $$
declare lim plan_limits%rowtype; per access_periods%rowtype; ex boolean; t text;
begin
  perform 1 from workspaces where id = new.workspace_id for update;
  select is_example into ex from projects where id = new.project_id;
  if ex then
    if (select count(*) from pieces where project_id = new.project_id) >= 2 then
      raise exception 'example_full' using errcode = 'VB001';
    end if;
    new.counts_toward_quota := false; new.quota_period_id := null; return new;
  end if;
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
