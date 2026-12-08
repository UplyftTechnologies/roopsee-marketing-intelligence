-- Shared data for the Procurement tab, in Supabase.
--
-- REVIEW FIRST, then run the whole file once in the Supabase SQL Editor. It is safe to run again (nothing is dropped, no data is replaced).
--
-- What it creates, all named mi_price_proc_*:
--   mi_price_proc_listings   the latest listing of each product on each shop (hit is null = looked for, not found)
--   mi_price_proc_choices    the links people confirmed or rejected, with a version number per row
--   mi_price_proc_lock       one row: who is reading procurement prices right now
--   mi_price_proc_* functions, the ONLY way to write
-- They are used by the same limited role and key as Price intelligence (mi_price_writer, see price-sync.sql).
--
-- It does not read, change or reference any other table. The website's public (anon) and signed-in (authenticated) keys get no access.
-- To remove everything again, see the end of the file.

begin;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'mi_price_writer') then
    create role mi_price_writer nologin noinherit;
  end if;
end $$;
grant usage on schema public to mi_price_writer;
grant mi_price_writer to authenticator;

create table if not exists public.mi_price_proc_listings (
  product_id text not null,
  site       text not null check (site in ('maccaron', 'faceshop', 'beautymatters', 'kindlife')),
  hit        jsonb,
  checked_at timestamptz not null,          -- worked out by the database from "how long ago", so a wrong computer clock does not matter
  updated_by text,
  primary key (product_id, site)
);

create table if not exists public.mi_price_proc_choices (
  product_id text not null,
  site       text not null check (site in ('maccaron', 'faceshop', 'beautymatters', 'kindlife')),
  pin        text,
  rejected   jsonb not null default '[]'::jsonb,
  version    integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (product_id, site)
);

create table if not exists public.mi_price_proc_lock (
  id          boolean primary key default true check (id),
  holder      text,
  token       uuid,
  acquired_at timestamptz,
  expires_at  timestamptz
);
insert into public.mi_price_proc_lock (id) values (true) on conflict (id) do nothing;

-- Only one computer reads the shops at a time; the lock lapses 5 minutes after the last renewal.
create or replace function public.mi_price_proc_lock_acquire(p_host text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare got mi_price_proc_lock;
begin
  update mi_price_proc_lock set holder = p_host, token = gen_random_uuid(), acquired_at = now(), expires_at = now() + interval '5 minutes'
   where id and (token is null or expires_at < now())
  returning * into got;
  if found then return jsonb_build_object('ok', true, 'token', got.token); end if;
  select * into got from mi_price_proc_lock where id;
  return jsonb_build_object('ok', false, 'holder', got.holder);
end $$;

create or replace function public.mi_price_proc_lock_renew(p_token uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update mi_price_proc_lock set expires_at = now() + interval '5 minutes' where id and token = p_token;
  return found;
end $$;

create or replace function public.mi_price_proc_lock_release(p_token uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update mi_price_proc_lock set holder = null, token = null, acquired_at = null, expires_at = null where id and token = p_token;
  return found;
end $$;

-- Save listings. Each row says how many seconds ago it was read; an older reading never replaces a newer one.
create or replace function public.mi_price_proc_put_listings(p_rows jsonb, p_by text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  insert into mi_price_proc_listings as t (product_id, site, hit, checked_at, updated_by)
  select x.product_id, x.site, nullif(x.hit, 'null'::jsonb), now() - make_interval(secs => greatest(coalesce(x.age_seconds, 0), 0)), p_by
    from jsonb_to_recordset(p_rows) as x(product_id text, site text, hit jsonb, age_seconds double precision)
  on conflict (product_id, site) do update set hit = excluded.hit, checked_at = excluded.checked_at, updated_by = excluded.updated_by
    where t.checked_at <= excluded.checked_at;
  get diagnostics n = row_count;
  return n;
end $$;

-- Save one person's choice. p_expected = the version the computer saw (0 = none). Refused when someone changed it since.
create or replace function public.mi_price_proc_save_choice(p_product text, p_site text, p_pin text, p_rejected jsonb, p_expected integer, p_by text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare cur mi_price_proc_choices;
begin
  if coalesce(p_expected, 0) = 0 then
    insert into mi_price_proc_choices (product_id, site, pin, rejected, updated_by) values (p_product, p_site, p_pin, coalesce(p_rejected, '[]'::jsonb), p_by)
    on conflict (product_id, site) do nothing
    returning * into cur;
  else
    update mi_price_proc_choices set pin = p_pin, rejected = coalesce(p_rejected, '[]'::jsonb), version = version + 1, updated_at = now(), updated_by = p_by
     where product_id = p_product and site = p_site and version = p_expected
    returning * into cur;
  end if;
  if found then return jsonb_build_object('saved', true, 'row', to_jsonb(cur)); end if;
  select * into cur from mi_price_proc_choices where product_id = p_product and site = p_site;
  return jsonb_build_object('saved', false, 'row', to_jsonb(cur));
end $$;

-- who may do what: the writer role reads these tables and calls these functions; the website's keys get nothing
do $$
declare t text; f record;
begin
  foreach t in array array['mi_price_proc_listings', 'mi_price_proc_choices', 'mi_price_proc_lock'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, mi_price_writer', t);
    execute format('grant select on table public.%I to mi_price_writer', t);
    execute format('drop policy if exists mi_price_read on public.%I', t);
    execute format('create policy mi_price_read on public.%I for select to mi_price_writer using (true)', t);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' and p.proname like 'mi\_price\_proc\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to mi_price_writer', f.sig);
  end loop;
end $$;

commit;

-- CHECK (run after the script). Expected: three mi_price_proc_* rows, each with SELECT only.
--   select table_name, string_agg(privilege_type, ', ') as can from information_schema.role_table_grants
--    where grantee = 'mi_price_writer' and table_name like 'mi\_price\_proc\_%' group by 1 order by 1;

-- REMOVE (only if you want it all gone; this deletes the shared procurement data)
--   drop function if exists public.mi_price_proc_lock_acquire, public.mi_price_proc_lock_renew, public.mi_price_proc_lock_release,
--        public.mi_price_proc_put_listings, public.mi_price_proc_save_choice;
--   drop table if exists public.mi_price_proc_listings, public.mi_price_proc_choices, public.mi_price_proc_lock;
