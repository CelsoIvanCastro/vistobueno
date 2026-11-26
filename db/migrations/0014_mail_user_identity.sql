-- 0014 (G04): los correos de autenticación quedan ligados a la IDENTIDAD estable del usuario (su id), no solo a la dirección.
-- Motivo: (1) el borrado de la cuenta debe coordinarse con un encolado en curso (bloqueo común sobre la fila del usuario) y
-- (2) un mensaje del usuario eliminado nunca debe asociarse a otra cuenta creada después con el mismo correo.
alter table outbound_mail add column user_id text;
create index outbound_mail_user_idx on outbound_mail (user_id) where state in ('pending', 'sending');

-- Lo heredado: los mensajes vivos se asocian al usuario que HOY tiene esa dirección (si existe); los que no tienen usuario
-- (cuenta ya eliminada) se cancelan y su cuerpo (con el enlace) se borra. No se reconstruye ningún usuario.
update outbound_mail m set user_id = u.id
  from "user" u
 where m.user_id is null and lower(u.email) = m.to_email and m.state in ('pending', 'sending');
update outbound_mail
   set state = 'expired', body = null, last_error = 'no_user', lease_until = null, updated_at = now()
 where user_id is null and state in ('pending', 'sending');

-- Marca de usuario eliminado (solo su id opaco, sin datos personales): permite revalidar DENTRO del bloqueo común que un
-- encolado tardío ya no pertenece a nadie. No se puede revalidar con la fila de "user": Better Auth invoca el envío de la
-- verificación mientras la fila del usuario recién creado aún no es visible para otras conexiones. Se limpia en housekeeping.
create table deleted_user_ids (
  user_id text primary key,
  deleted_at timestamptz not null default now()
);
select vb_lock_table('deleted_user_ids');

-- Exigido a lo nuevo; las filas históricas ya terminadas (sin usuario) no se tocan (NOT VALID).
alter table outbound_mail add constraint outbound_mail_has_user check (user_id is not null) not valid;
select vb_lock_functions();
