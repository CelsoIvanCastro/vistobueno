-- 0013 (G03): generación monótona de la necesidad de borrado. Antes, un DELETE en vuelo (iniciado cuando el archivo aún no
-- existía) terminaba retirando incondicionalmente la tarea aunque, mientras tanto, una escritura tardía hubiera creado un
-- archivo nuevo y registrado una compensación. Ahora cada compensación avanza `generation` (y libera el lease anterior) y
-- cada worker solo puede cerrar o reprogramar el trabajo que RECLAMÓ: misma generación y mismo claim_token.
alter table storage_deletions
  add column generation bigint not null default 1,
  add column claim_token uuid;
select vb_lock_functions();
