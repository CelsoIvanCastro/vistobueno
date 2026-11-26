-- 0015 (G01/G02, hallazgo de la revisión final): 0011 rellenó con el título ACTUAL de la pieza TODAS las versiones publicadas de
-- piezas sin borrador. Eso solo describe a la versión publicada VIGENTE de entonces; en las versiones anteriores equivale a
-- reconstruir un pasado con datos actuales (el revisor vería, en «Versión 1», el título de la versión 2). Esas filas anteriores
-- a la vigente vuelven a «desconocido» (NULL → «Título histórico no disponible»). Solo se tocan versiones publicadas ANTES de
-- aplicar 0011 y que ya tenían otra versión publicada posterior (también anterior a 0011); lo capturado o escrito después
-- (títulos reales) no se modifica. Las versiones publicadas son inmutables: los triggers de usuario y la restricción NOT VALID
-- de 0012 se desactivan solo dentro de esta migración (DDL transaccional) y la restricción se restablece NOT VALID.
alter table piece_versions disable trigger user;
alter table piece_versions drop constraint piece_versions_published_has_title;
update piece_versions v set title = null
 where v.state = 'published' and v.title is not null
   and v.published_at < (select applied_at from schema_migrations where name = 'db/migrations/0011_version_title.sql')
   and exists (select 1 from piece_versions n
                where n.piece_id = v.piece_id and n.state = 'published' and n.version_no > v.version_no
                  and n.published_at < (select applied_at from schema_migrations where name = 'db/migrations/0011_version_title.sql'));
alter table piece_versions add constraint piece_versions_published_has_title check (state <> 'published' or title is not null) not valid;
alter table piece_versions enable trigger user;
select vb_lock_functions();
