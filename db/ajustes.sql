-- Ajustes del tablero (presupuestos, suscripciones confirmadas, etc.)
create table if not exists ajustes (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  clave text not null,
  valor jsonb default '{}'::jsonb,
  actualizado timestamptz default now(),
  unique (owner, clave)
);
alter table ajustes enable row level security;
drop policy if exists solo_dueno on ajustes;
create policy solo_dueno on ajustes for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
revoke all on ajustes from anon;
notify pgrst, 'reload schema';
select 'ok' as resultado;
