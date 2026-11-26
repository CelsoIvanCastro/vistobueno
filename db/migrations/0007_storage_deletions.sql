-- 0007 (R5): cola durable de eliminación de archivos. Ninguna fila de storage_objects desaparece sin dejar, en la
-- MISMA transacción, una tarea de borrado (salvo que el borrado del archivo ya esté confirmado). Los bytes se
-- liberan solo al confirmarse la eliminación. La tarea no depende de ninguna FK: sobrevive al borrado de la cuenta.
alter table storage_objects add column written_at timestamptz; -- el archivo terminó de escribirse (durable)

create table storage_deletions (
  id uuid primary key default gen_random_uuid(),
  storage_key text not null unique,        -- clave aleatoria no reutilizable: una tarea vieja no puede tocar un archivo nuevo
  workspace_id uuid,                       -- sin FK a propósito
  object_id uuid,
  bytes bigint not null check (bytes >= 0),
  reason text not null,
  not_before timestamptz not null default now(),   -- una subida posiblemente en vuelo espera antes de borrarse
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  state text not null default 'pending' check (state in ('pending', 'failed')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index storage_deletions_due_idx on storage_deletions (state, next_attempt_at);
create index storage_deletions_ws_idx on storage_deletions (workspace_id);
select vb_lock_table('storage_deletions');

-- Traslado de lo heredado: los "pending_delete" pasan a la cola con sus bytes (siguen contados hasta confirmarse).
drop trigger c_release on storage_objects;
insert into storage_deletions(storage_key, workspace_id, object_id, bytes, reason)
  select storage_key, workspace_id, id, bytes, 'legacy_pending_delete' from storage_objects where status = 'pending_delete'
  on conflict (storage_key) do nothing;
delete from storage_objects where status = 'pending_delete';
alter table storage_objects drop constraint storage_objects_status_check;
alter table storage_objects add constraint storage_objects_status_check check (status in ('reserved', 'ready'));

-- Toda baja de un objeto se convierte en tarea, salvo que el archivo ya esté confirmado como borrado
-- (la app lo declara con el GUC vb.file_confirmed_deleted = id del objeto, solo dentro de esa transacción).
create or replace function vb_release_storage() returns trigger language plpgsql as $$
begin
  if current_setting('vb.file_confirmed_deleted', true) = old.id::text then
    update workspaces set storage_bytes = greatest(0, storage_bytes - old.bytes) where id = old.workspace_id;
    return old;
  end if;
  insert into storage_deletions(storage_key, workspace_id, object_id, bytes, reason, not_before, next_attempt_at)
  values (old.storage_key, old.workspace_id, old.id, old.bytes,
          coalesce(nullif(current_setting('vb.delete_reason', true), ''), 'unspecified'),
          case when old.status = 'ready' or old.written_at is not null then vb_now() else vb_now() + interval '15 minutes' end,
          case when old.status = 'ready' or old.written_at is not null then vb_now() else vb_now() + interval '15 minutes' end)
  on conflict (storage_key) do nothing;
  return old;
end $$;
create trigger c_release before delete on storage_objects for each row execute function vb_release_storage();

-- Al completarse la tarea (archivo confirmado como borrado) se liberan los bytes.
create function vb_task_done() returns trigger language plpgsql as $$
begin
  update workspaces set storage_bytes = greatest(0, storage_bytes - old.bytes) where id = old.workspace_id;
  return old;
end $$;
create trigger done after delete on storage_deletions for each row execute function vb_task_done();
grant execute on function vb_release_storage() to vb_app;
grant execute on function vb_task_done() to vb_app;
select vb_lock_functions();
