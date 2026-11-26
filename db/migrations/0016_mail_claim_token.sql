-- 0016 (J01): identidad del reclamo de cada mensaje. Un worker cuyo reclamo fue sustituido (p. ej. venció su lease y otro
-- worker reclamó el mensaje) no puede enviar ni escribir el resultado del nuevo dueño: toda transición exige su claim_token.
alter table outbound_mail add column claim_token uuid;
select vb_lock_functions();
