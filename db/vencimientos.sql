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

-- 4) Resúmenes de tarjeta (los lee el bot de los avisos de Santander)
create table if not exists resumenes (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  msg_id text not null,
  marca text default '', ultimos4 text default '',
  cierre date, vencimiento date,
  monto_ars numeric(16,2), monto_usd numeric(16,2),
  prox_cierre date, prox_vencimiento date,
  debito text default '',
  fecha_mail timestamptz, url text default '',
  pago_id uuid references pagos on delete set null,
  creado timestamptz default now(),
  unique (owner, msg_id, marca)
);
alter table resumenes enable row level security;
drop policy if exists solo_dueno on resumenes;
create policy solo_dueno on resumenes for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
revoke all on resumenes from anon;

create or replace function ingest_resumenes(p_token text, p_items jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare o uuid; n int := 0; it jsonb;
begin
  select owner into o from ingest_tokens where token = p_token;
  if o is null then raise exception 'clave inválida'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    insert into resumenes(owner, msg_id, marca, ultimos4, cierre, vencimiento, monto_ars, monto_usd, prox_cierre, prox_vencimiento, debito, fecha_mail, url)
    values (o, it->>'msg_id', coalesce(it->>'marca',''), coalesce(it->>'ultimos4',''),
      nullif(it->>'cierre','')::date, nullif(it->>'vencimiento','')::date,
      nullif(it->>'monto_ars','')::numeric, nullif(it->>'monto_usd','')::numeric,
      nullif(it->>'prox_cierre','')::date, nullif(it->>'prox_vencimiento','')::date,
      coalesce(it->>'debito',''), nullif(it->>'fecha_mail','')::timestamptz, coalesce(it->>'url',''))
    on conflict (owner, msg_id, marca) do nothing;
    if found then n := n + 1; end if;
  end loop;
  update ingest_tokens set ultimo_uso = now() where owner = o;
  return n;
end $$;
revoke all on function ingest_resumenes(text, jsonb) from public;
grant execute on function ingest_resumenes(text, jsonb) to anon, authenticated;
notify pgrst, 'reload schema';
select 'ok' as resultado;
