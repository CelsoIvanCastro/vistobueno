-- 0011 (F02): el título forma parte de la VERSIÓN. Antes vivía solo en `pieces`, compartido por todas las versiones:
-- editar el título de un borrador lo mostraba al revisor junto al texto aprobado de la versión anterior.
-- Ahora el revisor ve el título de la versión PUBLICADA; el de `pieces` es solo el título de trabajo del propietario.
alter table piece_versions add column title text check (title is null or char_length(title) between 1 and 120);

-- Relleno de lo heredado. Las versiones publicadas son inmutables y la restricción de acceso vencido también aplica a
-- esta actualización, así que se desactivan los triggers de usuario SOLO dentro de esta migración (DDL transaccional).
-- Solo se rellenan piezas SIN borrador pendiente: ahí `pieces.title` es el título vigente. En piezas con un borrador
-- abierto al actualizar no se puede saber cuál era el título publicado; su título queda NULL y el revisor sigue viendo
-- el título de trabajo de la pieza hasta que se publique una versión nueva (limitación documentada).
alter table piece_versions disable trigger user;
update piece_versions v set title = p.title
  from pieces p
 where p.id = v.piece_id and v.title is null
   and not exists (select 1 from piece_versions d where d.piece_id = p.id and d.state = 'draft');
alter table piece_versions enable trigger user;
select vb_lock_functions();
