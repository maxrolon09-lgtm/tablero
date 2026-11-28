-- 1) Ajustes (presupuestos, suscripciones)
create table if not exists ajustes (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  clave text not null, valor jsonb default '{}'::jsonb, actualizado timestamptz default now(),
  unique (owner, clave)
);
alter table ajustes enable row level security;
drop policy if exists solo_dueno on ajustes;
create policy solo_dueno on ajustes for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
revoke all on ajustes from anon;

-- 2) Vencimientos que no son pagos (documentos, auto, contratos, garantías)
create table if not exists vencimientos (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  espacio_id uuid references espacios on delete set null,
  titulo text not null,
  categoria text default 'Otro',
  fecha date not null,
  aviso_dias int default 30,
  cada_meses int,
  detalle text default '',
  monto numeric(16,2),
  moneda text default 'ARS',
  cuenta_id uuid references cuentas on delete set null,
  consumo_id uuid references consumos on delete set null,
  estado text default 'Vigente',
  historial jsonb default '[]'::jsonb,
  creado timestamptz default now()
);
alter table vencimientos enable row level security;
drop policy if exists solo_dueno on vencimientos;
create policy solo_dueno on vencimientos for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
revoke all on vencimientos from anon;
alter table documentos add column if not exists vencimiento_id uuid references vencimientos on delete set null;

-- 3) Respaldo semanal: el bot de Gmail baja todo con su clave
create or replace function exportar_todo(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o uuid; r jsonb := '{}'::jsonb; t text; v jsonb;
begin
  select owner into o from ingest_tokens where token = p_token;
  if o is null then raise exception 'clave inválida'; end if;
  foreach t in array array['espacios','proyectos','temas','pendientes','bitacora','pagos','recordatorios','documentos','cuentas','consumos','mails','vencimientos','ajustes'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('select coalesce(jsonb_agg(to_jsonb(x) - ''owner''), ''[]''::jsonb) from %I x where owner = $1', t) into v using o;
    r := r || jsonb_build_object(t, v);
  end loop;
  update ingest_tokens set ultimo_uso = now() where owner = o;
  return r;
end $$;
revoke all on function exportar_todo(text) from public;
grant execute on function exportar_todo(text) to anon, authenticated;

notify pgrst, 'reload schema';
select 'ok' as resultado;
