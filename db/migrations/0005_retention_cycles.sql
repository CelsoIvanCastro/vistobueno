-- 0005 (R2): ciclos de retención. Un aviso solo acredita el vencimiento concreto (access_end) al que se envió.
-- workspaces.retention_notice_at queda en desuso: un aviso antiguo y aislado NO autoriza ninguna purga.
-- Los avisos heredados no se convierten en ciclos (son ambiguos): al actualizar se avisará de nuevo.
create table retention_cycles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  access_end timestamptz not null,
  grace_end timestamptz not null,
  state text not null default 'pending' check (state in ('pending', 'sending', 'failed', 'sent', 'obsolete', 'purged')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  claim_token uuid,
  claim_until timestamptz,
  notice_sent_at timestamptz,
  notice_evidence text check (notice_evidence is null or notice_evidence = 'provider_accepted'),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, access_end),
  check (state not in ('sent', 'purged') or (notice_sent_at is not null and notice_evidence is not null))
);
create index retention_cycles_due_idx on retention_cycles (state, next_attempt_at);
select vb_lock_table('retention_cycles');
select vb_lock_functions();
