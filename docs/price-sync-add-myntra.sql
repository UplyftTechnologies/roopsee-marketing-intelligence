-- Lets the shared price tables in Supabase hold Myntra.
--
-- WHY: price-sync.sql restricts mi_price_snapshots.site and mi_price_matches.site to 'nykaa', 'tira', 'purplle'. Without this change Supabase
-- refuses every Myntra reading and match, so Myntra prices would stay on the computer that read them and never reach the others.
-- (A database set up from the current price-sync.sql already allows Myntra and does not need this file.)
--
-- REVIEW FIRST, then run the whole file once in the Supabase SQL Editor of the project that holds the mi_price_* tables.
-- It is safe to run again. It changes two CHECK constraints only: no row is changed or removed, and no other table or function is touched.
-- Existing rows all use the three old sites, so the new constraints accept them.
--
-- To undo (only while no Myntra row exists yet): run the same file with 'myntra' removed from both lists below.

begin;

-- find and drop the old site checks (by what they say, not by name, so a renamed constraint is found too)
do $$
declare c record;
begin
  for c in
    select conrelid::regclass as tbl, conname
    from pg_constraint
    where contype = 'c'
      and conrelid in ('public.mi_price_snapshots'::regclass, 'public.mi_price_matches'::regclass)
      and pg_get_constraintdef(oid) ilike '%site%purplle%'
  loop
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
  end loop;
end $$;

alter table public.mi_price_snapshots
  add constraint mi_price_snapshots_site_check check (site in ('nykaa', 'tira', 'purplle', 'myntra'));
alter table public.mi_price_matches
  add constraint mi_price_matches_site_check check (site in ('nykaa', 'tira', 'purplle', 'myntra'));

commit;
