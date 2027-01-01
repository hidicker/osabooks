-- Each registered entity files its own GST return. Under the GST lock alone a
-- bank line's account may be changed, since one expense account for another
-- alters no return -- but an account of another entity's moves the GST from
-- one filed return to the other. Found by exploratory testing (F66): the page
-- compared every entity's returns added together, and this rule compared the
-- treatment and not the account, so neither saw it. The same rule is in
-- packages/core/src/lock-watch.ts (lockWatchEntityMoves) for books kept in a
-- folder; the cases in lock-watch.test.js are the ones both must agree on.
--
-- A trigger of its own beside lock_watch_note, as lock_watch_confirm is.

/** Whose a coding's account is: "Advertising - 400", "400 Advertising", or a name with no code. */
create or replace function public.lock_watch_entity_of(entities jsonb, label text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(
    entities #>> array['accounts', substring(said from '\S+$')],
    entities #>> array['accounts', substring(said from '^\S+')],
    entities #>> array['accounts', 'name:' || said]
  )
  from (select btrim(regexp_replace(coalesce(label, ''), '^NB\s+', '', 'i')) as said) x
  where said <> '';
$$;
revoke all on function public.lock_watch_entity_of(jsonb, text) from public, anon, authenticated;

/** Whether an entity files GST. */
create or replace function public.lock_watch_files_gst(entities jsonb, id text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from jsonb_array_elements(
      case when jsonb_typeof(entities -> 'entities') = 'array' then entities -> 'entities' else '[]'::jsonb end
    ) e
    where e ->> 'id' = id
      and coalesce(e ->> 'gstRegistered', 'true') <> 'false'
      and coalesce(e ->> 'kind', '') <> 'personal'
  );
$$;
revoke all on function public.lock_watch_files_gst(jsonb, text) from public, anon, authenticated;

/** Lines and accounts moved from one entity's locked return to another's. */
create or replace function public.lock_watch_entity_moves(
  old_decisions jsonb, new_decisions jsonb, old_entities jsonb, new_entities jsonb, gst_lock text, txns jsonb
)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  -- Each part is opened once and joined: a path looked up line by line unpacks
  -- the whole part again for every line.
  with line as materialized (
    select t.id, t.day, o.value as o, n.value as n
    from (
      select x ->> 'id' as id, x ->> 'date' as day
      from jsonb_array_elements(case when gst_lock is null then '[]'::jsonb else coalesce(txns, '[]'::jsonb) end) x
    ) t
    join jsonb_each(coalesce(old_decisions -> 'overrides', '{}'::jsonb)) o on o.key = t.id
    join jsonb_each(coalesce(new_decisions -> 'overrides', '{}'::jsonb)) n on n.key = t.id
  ),
  taxed as (
    select id, coalesce(o ->> 'claimIn', day) as d, o ->> 'code' as old_code, n ->> 'code' as new_code
    from line
    where coalesce(o ->> 'claimIn', day) <= gst_lock
      and (o ->> 'treatment' in ('standard', 'zero-rated') or n ->> 'treatment' in ('standard', 'zero-rated'))
  ),
  -- The codings in use, each looked up once: thousands of lines share a few.
  was as materialized (
    select code, public.lock_watch_entity_of(old_entities, code) as whose
    from (select distinct old_code as code from taxed where old_code is not null) c
  ),
  now as materialized (
    select code, public.lock_watch_entity_of(new_entities, code) as whose
    from (select distinct new_code as code from taxed where new_code is not null) c
  )
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'entity', 'key', taxed.id, 'date', taxed.d)), '[]'::jsonb)
  from taxed
  join was on was.code = taxed.old_code
  join now on now.code = taxed.new_code
  where was.whose <> now.whose
    and (public.lock_watch_files_gst(old_entities, was.whose) or public.lock_watch_files_gst(new_entities, now.whose));
$$;
revoke all on function public.lock_watch_entity_moves(jsonb, jsonb, jsonb, jsonb, text, jsonb) from public, anon, authenticated;

/** Documents dated in a lock that said whose they were, and now say otherwise. */
create or replace function public.lock_watch_document_moves(old_data jsonb, new_data jsonb, upto text)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'invoice''s entity', 'key', o ->> 'number', 'date', o ->> 'issued')), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(old_data) = 'array' then old_data else '[]'::jsonb end) o
  join jsonb_array_elements(case when jsonb_typeof(new_data) = 'array' then new_data else '[]'::jsonb end) n
    on coalesce(o ->> 'kind', '') = coalesce(n ->> 'kind', '')
   and coalesce(o ->> 'number', '') = coalesce(n ->> 'number', '')
  where o ->> 'issued' <= upto
    and o ->> 'entityId' is not null
    and o ->> 'entityId' is distinct from n ->> 'entityId';
$$;
revoke all on function public.lock_watch_document_moves(jsonb, jsonb, text) from public, anon, authenticated;

create or replace function public.lock_watch_entity_note()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  decisions_now jsonb;
  entities_now jsonb;
  dates record;
  txns jsonb;
  moved jsonb;
begin
  if new.part::text not in ('decisions', 'entities', 'invoices') then return new; end if;
  if new.part::text = 'decisions' then
    -- Judged by the locks being saved, as lock_watch_note does.
    decisions_now := new.data;
  else
    select data into decisions_now from public.book_parts where book_id = new.book_id and part = 'decisions';
  end if;
  dates := public.lock_watch_dates(decisions_now);
  if dates.year_lock is null and dates.gst_lock is null then return new; end if;

  if new.part::text = 'invoices' then
    moved := public.lock_watch_document_moves(old.data, new.data, greatest(coalesce(dates.year_lock, ''), coalesce(dates.gst_lock, '')));
  elsif dates.gst_lock is null then
    return new;
  else
    select data into txns from public.book_parts where book_id = new.book_id and part = 'transactions';
    if new.part::text = 'decisions' then
      select data into entities_now from public.book_parts where book_id = new.book_id and part = 'entities';
      moved := public.lock_watch_entity_moves(old.data, new.data, entities_now, entities_now, dates.gst_lock, txns);
    else
      moved := public.lock_watch_entity_moves(decisions_now, decisions_now, old.data, new.data, dates.gst_lock, txns);
    end if;
  end if;
  if jsonb_array_length(moved) > 0 then
    raise exception 'That period is locked; move the lock date first.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.lock_watch_entity_note() from public, anon, authenticated;

-- On update only: a part written for the first time has nothing to move from.
drop trigger if exists lock_watch_entity on public.book_parts;
create trigger lock_watch_entity
  before update of data on public.book_parts
  for each row execute function public.lock_watch_entity_note();
