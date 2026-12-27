-- 526: A partner's contact keeps the name we gave it.

do $mig$
declare
  src text;
  old_line constant text := $l$name             = coalesce(nullif(per->>'name', ''), name),$l$;
  new_line constant text := $l$name             = case when coalesce(tags, '{}') && array['Partner', 'Wholesaler']::text[]
                                then coalesce(nullif(name, ''), nullif(per->>'name', ''))
                                else coalesce(nullif(per->>'name', ''), name) end,$l$;
begin
  select pg_get_functiondef('public.ingest_apply(bigint, jsonb)'::regprocedure) into src;
  if position(new_line in src) > 0 then return; end if;
  if position(old_line in src) = 0 then
    raise exception '526: the seller rename line was not found in ingest_apply';
  end if;
  execute replace(src, old_line, new_line);
end
$mig$;
