-- Herramientas · Retenciones SUSS (Libro de Sueldos) + F.931 (Declaración en línea)
-- Carga: el bot llama a ingest_retsuss(clave, datos) con la misma clave de carga que el lector de Santander.
-- Re-correr un período lo reemplaza (detalle y presentaciones) o lo actualiza (totales y F.931).

create table if not exists ret_suss_periodos (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  cuit text not null,
  empresa text not null default '',
  periodo date not null,
  total_arca numeric(18,2) default 0,
  total_detalle numeric(18,2) default 0,
  certificados int default 0,
  leido timestamptz default now(),
  unique (owner, cuit, periodo)
);

create table if not exists ret_suss (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  cuit text not null,
  empresa text not null default '',
  periodo date not null,
  cuit_agente text not null,
  razon_agente text default '',
  fecha date,
  certificado text not null,
  importe numeric(18,2) not null default 0
);
create index if not exists ret_suss_idx on ret_suss(owner, cuit, periodo);

create table if not exists f931 (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  cuit text not null,
  empresa text not null default '',
  periodo date not null,
  secuencia int default 0,
  rectificativas int default 0,
  fecha_presentacion text default '',
  nomina int,
  c301 numeric(18,2) default 0, c302 numeric(18,2) default 0, c351 numeric(18,2) default 0, c352 numeric(18,2) default 0,
  c360 numeric(18,2) default 0, c312 numeric(18,2) default 0, c028 numeric(18,2) default 0, c270 numeric(18,2) default 0,
  c935 numeric(18,2) default 0,
  total_ingresar numeric(18,2) default 0,
  saldo_ret_anterior numeric(18,2) default 0,
  ret_periodo numeric(18,2) default 0,
  ret_total numeric(18,2) default 0,
  ret_aplicadas_ss numeric(18,2) default 0,
  ret_aplicadas_os numeric(18,2) default 0,
  saldo_ret_futuro numeric(18,2) default 0,
  ley27430_detraido numeric(18,2) default 0,
  extra jsonb default '{}'::jsonb,
  leido timestamptz default now(),
  unique (owner, cuit, periodo)
);

create table if not exists f931_presentaciones (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  cuit text not null,
  periodo date not null,
  secuencia int not null,
  secuencia_txt text default '',
  empleados int,
  fecha text default '',
  unique (owner, cuit, periodo, secuencia)
);

create table if not exists herr_corridas (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  herramienta text not null,
  fecha timestamptz default now(),
  resumen jsonb default '{}'::jsonb
);

do $$ declare t text; begin
  foreach t in array array['ret_suss_periodos','ret_suss','f931','f931_presentaciones','herr_corridas'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists solo_dueno on %I', t);
    execute format('create policy solo_dueno on %I for all to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()))', t);
    execute format('revoke all on %I from anon', t);
  end loop;
end $$;

create or replace function ingest_retsuss(p_token text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o uuid; it jsonb; n_ret int := 0; n_per int := 0; n_f int := 0; n_p int := 0;
begin
  select owner into o from ingest_tokens where token = p_token;
  if o is null then raise exception 'clave inválida'; end if;

  -- Retenciones: por cada período informado se reemplaza el detalle completo
  for it in select * from jsonb_array_elements(coalesce(p_data->'periodos','[]')) loop
    insert into ret_suss_periodos(owner, cuit, empresa, periodo, total_arca, total_detalle, certificados, leido)
    values (o, it->>'cuit', coalesce(it->>'empresa',''), (it->>'periodo')::date,
            coalesce((it->>'total_arca')::numeric,0), coalesce((it->>'total_detalle')::numeric,0),
            coalesce((it->>'certificados')::int,0), now())
    on conflict (owner, cuit, periodo) do update set empresa = excluded.empresa, total_arca = excluded.total_arca,
      total_detalle = excluded.total_detalle, certificados = excluded.certificados, leido = now();
    delete from ret_suss where owner = o and cuit = it->>'cuit' and periodo = (it->>'periodo')::date;
    n_per := n_per + 1;
  end loop;
  for it in select * from jsonb_array_elements(coalesce(p_data->'retenciones','[]')) loop
    insert into ret_suss(owner, cuit, empresa, periodo, cuit_agente, razon_agente, fecha, certificado, importe)
    values (o, it->>'cuit', coalesce(it->>'empresa',''), (it->>'periodo')::date, it->>'cuit_agente',
            coalesce(it->>'razon_agente',''), nullif(it->>'fecha','')::date, it->>'certificado', coalesce((it->>'importe')::numeric,0));
    n_ret := n_ret + 1;
  end loop;

  -- F.931: última presentación vigente por período
  for it in select * from jsonb_array_elements(coalesce(p_data->'f931','[]')) loop
    insert into f931(owner, cuit, empresa, periodo, secuencia, rectificativas, fecha_presentacion, nomina,
      c301, c302, c351, c352, c360, c312, c028, c270, c935, total_ingresar,
      saldo_ret_anterior, ret_periodo, ret_total, ret_aplicadas_ss, ret_aplicadas_os, saldo_ret_futuro, ley27430_detraido, extra, leido)
    values (o, it->>'cuit', coalesce(it->>'empresa',''), (it->>'periodo')::date, coalesce((it->>'secuencia')::int,0),
      coalesce((it->>'rectificativas')::int,0), coalesce(it->>'fecha_presentacion',''), nullif(it->>'nomina','')::int,
      coalesce((it->>'c301')::numeric,0), coalesce((it->>'c302')::numeric,0), coalesce((it->>'c351')::numeric,0), coalesce((it->>'c352')::numeric,0),
      coalesce((it->>'c360')::numeric,0), coalesce((it->>'c312')::numeric,0), coalesce((it->>'c028')::numeric,0), coalesce((it->>'c270')::numeric,0),
      coalesce((it->>'c935')::numeric,0), coalesce((it->>'total_ingresar')::numeric,0),
      coalesce((it->>'saldo_ret_anterior')::numeric,0), coalesce((it->>'ret_periodo')::numeric,0), coalesce((it->>'ret_total')::numeric,0),
      coalesce((it->>'ret_aplicadas_ss')::numeric,0), coalesce((it->>'ret_aplicadas_os')::numeric,0), coalesce((it->>'saldo_ret_futuro')::numeric,0),
      coalesce((it->>'ley27430_detraido')::numeric,0), coalesce(it->'extra','{}'::jsonb), now())
    on conflict (owner, cuit, periodo) do update set empresa = excluded.empresa, secuencia = excluded.secuencia,
      rectificativas = excluded.rectificativas, fecha_presentacion = excluded.fecha_presentacion, nomina = excluded.nomina,
      c301 = excluded.c301, c302 = excluded.c302, c351 = excluded.c351, c352 = excluded.c352, c360 = excluded.c360,
      c312 = excluded.c312, c028 = excluded.c028, c270 = excluded.c270, c935 = excluded.c935, total_ingresar = excluded.total_ingresar,
      saldo_ret_anterior = excluded.saldo_ret_anterior, ret_periodo = excluded.ret_periodo, ret_total = excluded.ret_total,
      ret_aplicadas_ss = excluded.ret_aplicadas_ss, ret_aplicadas_os = excluded.ret_aplicadas_os,
      saldo_ret_futuro = excluded.saldo_ret_futuro, ley27430_detraido = excluded.ley27430_detraido, extra = excluded.extra, leido = now();
    delete from f931_presentaciones where owner = o and cuit = it->>'cuit' and periodo = (it->>'periodo')::date;
    n_f := n_f + 1;
  end loop;
  for it in select * from jsonb_array_elements(coalesce(p_data->'presentaciones','[]')) loop
    insert into f931_presentaciones(owner, cuit, periodo, secuencia, secuencia_txt, empleados, fecha)
    values (o, it->>'cuit', (it->>'periodo')::date, (it->>'secuencia')::int, coalesce(it->>'secuencia_txt',''),
            nullif(it->>'empleados','')::int, coalesce(it->>'fecha',''))
    on conflict (owner, cuit, periodo, secuencia) do update set secuencia_txt = excluded.secuencia_txt,
      empleados = excluded.empleados, fecha = excluded.fecha;
    n_p := n_p + 1;
  end loop;

  if p_data ? 'corrida' then
    insert into herr_corridas(owner, herramienta, resumen) values (o, 'retenciones_suss', p_data->'corrida');
  end if;
  update ingest_tokens set ultimo_uso = now() where owner = o;
  return jsonb_build_object('periodos', n_per, 'retenciones', n_ret, 'f931', n_f, 'presentaciones', n_p);
end $$;
revoke all on function ingest_retsuss(text, jsonb) from public;
grant execute on function ingest_retsuss(text, jsonb) to anon, authenticated;
notify pgrst, 'reload schema';
