-- A document has an id of its own now (F64): two suppliers may each have sent
-- a bill "1001", and a number can be corrected after a bill is posted. Its id
-- is the number it was first saved under unless another document has that id,
-- so `id` is absent on every document saved before, and nothing stored needs
-- rewriting: coalesce(id, number) is the key they already have.
--
-- Found by kind and number, the two bills "1001" were joined to each other,
-- and a save that touched neither was refused as a change in the locked
-- period. Apply this before the app that writes ids is released.
--
-- The same rule is in packages/core/src/lock-watch.ts for books in a folder.

/** What a document is known by: its kind, and its id or, without one, its number. */
create or replace function public.lock_watch_doc_key(doc jsonb)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(doc ->> 'kind', '') || ':' || coalesce(doc ->> 'id', doc ->> 'number', '');
$$;
revoke all on function public.lock_watch_doc_key(jsonb) from public, anon, authenticated;

create or replace function public.lock_watch_changes(
  the_part text, old_data jsonb, new_data jsonb, year_lock text, gst_lock text, txns jsonb
)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  upto text := greatest(coalesce(year_lock, ''), coalesce(gst_lock, ''));
  found jsonb := '[]'::jsonb;
begin
  if upto = '' then return found; end if;

  if the_part = 'transactions' then
    select coalesce(jsonb_agg(jsonb_build_object('kind', 'bank line', 'key', k, 'date', d)), '[]'::jsonb) into found
    from (
      select coalesce(o.id, n.id) as k, coalesce(o.d, n.d) as d
      from (select t ->> 'id' as id, t ->> 'date' as d, t - 'extras' as v from jsonb_array_elements(coalesce(old_data, '[]')) t where t ->> 'date' <= upto) o
      full join (select t ->> 'id' as id, t ->> 'date' as d, t - 'extras' as v from jsonb_array_elements(coalesce(new_data, '[]')) t where t ->> 'date' <= upto) n
        on o.id = n.id
      where o.v is distinct from n.v
      limit 50
    ) x;

  elsif the_part = 'invoices' then
    select coalesce(jsonb_agg(jsonb_build_object('kind', 'invoice', 'key', k, 'date', d)), '[]'::jsonb) into found
    from (
      select coalesce(o.num, n.num) as k, coalesce(o.d, n.d) as d
      from (
        select
          public.lock_watch_doc_key(t) as doc_key,
          t ->> 'number' as num,
          t ->> 'issued' as d,
          public.lock_watch_doc(t) as v
        from jsonb_array_elements(coalesce(old_data, '[]')) t
        where t ->> 'issued' <= upto
      ) o
      full join (
        select
          public.lock_watch_doc_key(t) as doc_key,
          t ->> 'number' as num,
          t ->> 'issued' as d,
          public.lock_watch_doc(t) as v
        from jsonb_array_elements(coalesce(new_data, '[]')) t
        where t ->> 'issued' <= upto
      ) n
        on o.doc_key = n.doc_key
      -- Its number too: a document renumbered is no longer what was filed.
      where o.v is distinct from n.v or o.num is distinct from n.num
      limit 50
    ) x;

  elsif the_part = 'decisions' then
    with all_tx as (
      select t ->> 'id' as id, t ->> 'date' as d from jsonb_array_elements(coalesce(txns, '[]')) t
    ),
    dated as (
      select id, d from all_tx where d <= upto
    ),
    coding as (
      select 'coding' as kind, dated.id as k, dated.d as d
      from dated
      where (
        case when year_lock is not null and dated.d <= year_lock
          then jsonb_build_object('code', old_data #> array['overrides', dated.id, 'code'], 'treatment', old_data #> array['overrides', dated.id, 'treatment'], 'side', old_data #> array['overrides', dated.id, 'side'], 'claimIn', old_data #> array['overrides', dated.id, 'claimIn'])
          else jsonb_build_object('treatment', old_data #> array['overrides', dated.id, 'treatment'], 'side', old_data #> array['overrides', dated.id, 'side'], 'claimIn', old_data #> array['overrides', dated.id, 'claimIn'])
        end
      ) is distinct from (
        case when year_lock is not null and dated.d <= year_lock
          then jsonb_build_object('code', new_data #> array['overrides', dated.id, 'code'], 'treatment', new_data #> array['overrides', dated.id, 'treatment'], 'side', new_data #> array['overrides', dated.id, 'side'], 'claimIn', new_data #> array['overrides', dated.id, 'claimIn'])
          else jsonb_build_object('treatment', new_data #> array['overrides', dated.id, 'treatment'], 'side', new_data #> array['overrides', dated.id, 'side'], 'claimIn', new_data #> array['overrides', dated.id, 'claimIn'])
        end
      )
    ),
    unconfirmed as (
      select 'unconfirmed' as kind, dated.id as k, dated.d as d
      from dated
      where coalesce(old_data #>> array['overrides', dated.id, 'confirmed'], 'false') = 'true'
        and coalesce(new_data #>> array['overrides', dated.id, 'confirmed'], 'false') <> 'true'
    ),
    late_claim as (
      select 'late GST claim' as kind, all_tx.id as k,
             coalesce(new_data #>> array['overrides', all_tx.id, 'claimIn'], old_data #>> array['overrides', all_tx.id, 'claimIn'], all_tx.d) as d
      from all_tx
      where gst_lock is not null
        and all_tx.d > upto
        and (
          (old_data #>> array['overrides', all_tx.id, 'claimIn'] is not null and old_data #>> array['overrides', all_tx.id, 'claimIn'] <= gst_lock)
          or (new_data #>> array['overrides', all_tx.id, 'claimIn'] is not null and new_data #>> array['overrides', all_tx.id, 'claimIn'] <= gst_lock)
        )
        and jsonb_build_object(
          'treatment', old_data #> array['overrides', all_tx.id, 'treatment'],
          'side', old_data #> array['overrides', all_tx.id, 'side'],
          'claimIn', old_data #> array['overrides', all_tx.id, 'claimIn']
        ) is distinct from jsonb_build_object(
          'treatment', new_data #> array['overrides', all_tx.id, 'treatment'],
          'side', new_data #> array['overrides', all_tx.id, 'side'],
          'claimIn', new_data #> array['overrides', all_tx.id, 'claimIn']
        )
    ),
    split as (
      select 'split' as kind, dated.id as k, dated.d as d from dated
      where dated.d <= upto
        and (old_data #> array['splits', dated.id]) is distinct from (new_data #> array['splits', dated.id])
    ),
    matched as (
      select 'invoice match' as kind, dated.id as k, dated.d as d from dated
      where dated.d <= upto
        and (old_data #> array['invoiceMatches', dated.id]) is distinct from (new_data #> array['invoiceMatches', dated.id])
    ),
    transferred as (
      select 'transfer' as kind, dated.id as k, dated.d as d from dated
      where dated.d <= upto
        and (old_data #> array['transfers', dated.id]) is distinct from (new_data #> array['transfers', dated.id])
    ),
    journals as (
      select 'manual journal' as kind, coalesce(o.id, n.id) as k, coalesce(o.d, n.d) as d
      from (select j ->> 'id' as id, j ->> 'date' as d, jsonb_build_object('date', j -> 'date', 'lines', j -> 'lines', 'deleted', j -> 'deleted') as v from jsonb_array_elements(coalesce(old_data -> 'manualJournals', '[]')) j where j ->> 'date' <= upto) o
      full join (select j ->> 'id' as id, j ->> 'date' as d, jsonb_build_object('date', j -> 'date', 'lines', j -> 'lines', 'deleted', j -> 'deleted') as v from jsonb_array_elements(coalesce(new_data -> 'manualJournals', '[]')) j where j ->> 'date' <= upto) n
        on o.id = n.id
      where o.v is distinct from n.v
    )
    select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'key', k, 'date', d)), '[]'::jsonb) into found
    from (
      select * from coding
      union all select * from unconfirmed
      union all select * from late_claim
      union all select * from split
      union all select * from matched
      union all select * from transferred
      union all select * from journals
      limit 50
    ) x;
  end if;
  return found;
end;
$$;

revoke all on function public.lock_watch_changes(text, jsonb, jsonb, text, text, jsonb) from public, anon, authenticated;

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
    on public.lock_watch_doc_key(o) = public.lock_watch_doc_key(n)
  where o ->> 'issued' <= upto
    and o ->> 'entityId' is not null
    and o ->> 'entityId' is distinct from n ->> 'entityId';
$$;
revoke all on function public.lock_watch_document_moves(jsonb, jsonb, text) from public, anon, authenticated;
