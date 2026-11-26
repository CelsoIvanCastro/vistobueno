-- 0012 (G01): toda versión publicada a partir de ahora lleva su título. 0011 dejó en NULL el título de las versiones de
-- piezas con un borrador abierto (irrecuperable) y la publicación de ese borrador heredado no lo completaba.
-- Estrategia explícita para lo histórico: esas filas NO se tocan (versiones publicadas = evidencia inmutable; no se inventa
-- un pasado) y se muestran con una indicación neutra. La restricción es NOT VALID a propósito: se exige solo a las filas
-- nuevas o modificadas (publicar un borrador sin título falla en la base aunque falle la aplicación) y no obliga a
-- conservar un título para las versiones históricas cuyo título se desconoce.
alter table piece_versions
  add constraint piece_versions_published_has_title check (state <> 'published' or title is not null) not valid;
select vb_lock_functions();
