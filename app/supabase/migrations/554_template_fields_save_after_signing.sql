-- 554: A template's fields can be edited after a contract made from it is signed.

create or replace function public.contract_fields_lock_completed()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare cid bigint;
begin
  if tg_op = 'DELETE' then cid := old.contract_id; else cid := new.contract_id; end if;
  if exists (select 1 from public.contracts c where c.id = cid and c.status = 'completed') then
    if tg_op = 'UPDATE' and (to_jsonb(new) - 'template_field_id' - 'updated_at') = (to_jsonb(old) - 'template_field_id' - 'updated_at')
       and (new.template_field_id is null or new.template_field_id is not distinct from old.template_field_id) then
      return new;
    end if;
    raise exception 'contract % is completed; its field values are locked', cid;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $function$;
