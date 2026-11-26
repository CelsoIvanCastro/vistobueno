-- 0009 (R8): ninguna pieza queda exenta de la cuota de creación, tampoco en el proyecto de ejemplo. Las muestras
-- iniciales consumen cuota como cualquier pieza: borrar piezas nunca la devuelve, así que no hay forma de regenerarla.
-- Las piezas de ejemplo que ya existen con counts_toward_quota = false se dejan tal cual: no se puede demostrar
-- cuáles eran las muestras originales y no se sanciona retroactivamente.
create or replace function vb_limit_pieces() returns trigger language plpgsql as $$
declare lim plan_limits%rowtype; per access_periods%rowtype; pid uuid; t text;
begin
  perform 1 from workspaces where id = new.workspace_id for update;
  t := vb_tier(new.workspace_id);
  select * into lim from plan_limits where tier = t;
  if not found then raise exception 'access_expired' using errcode = 'VB001'; end if;
  -- periodo vigente según los que realmente conceden acceso en este entorno
  select id into pid from valid_access_periods
   where workspace_id = new.workspace_id and kind = t and ends_at > vb_now() order by starts_at limit 1;
  select * into per from access_periods where id = pid for update;
  if per.pieces_used >= lim.max_pieces then raise exception 'limit_pieces' using errcode = 'VB001'; end if;
  update access_periods set pieces_used = pieces_used + 1 where id = per.id;
  new.quota_period_id := per.id;
  new.counts_toward_quota := true;
  return new;
end $$;

-- El indicador de ejemplo no se puede cambiar después de crear el proyecto (convertir uno normal en "ejemplo"
-- ni al revés). Sigue habiendo a lo sumo un ejemplo por espacio (índice único parcial de 0001).
create function vb_example_flag_guard() returns trigger language plpgsql as $$
begin
  if new.is_example is distinct from old.is_example then raise exception 'example_flag_immutable' using errcode = 'VB001'; end if;
  return new;
end $$;
create trigger d_example_guard before update on projects for each row execute function vb_example_flag_guard();
grant execute on function vb_limit_pieces() to vb_app;
grant execute on function vb_example_flag_guard() to vb_app;
select vb_lock_functions();
