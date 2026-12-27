-- 510: The underwrite decline, on the deal.

alter table public.deals
  add column if not exists underwrite_decline_reason text,
  add column if not exists underwrite_decline_note text,
  add column if not exists underwrite_decline_private_note text,
  add column if not exists underwrite_declined_by uuid,
  add column if not exists underwrite_declined_at timestamptz;

with last as (
  select distinct on (a.entity_id) a.entity_id as deal_id, a.body, a.actor_id, a.created_at
  from public.activity a
  where a.entity_type = 'deal' and a.title = 'Underwrite declined' and nullif(btrim(a.body), '') is not null
  order by a.entity_id, a.created_at desc
)
update public.deals d set
  underwrite_decline_reason = btrim(split_part(l.body, E'\n\n', 1)),
  underwrite_decline_private_note = nullif(btrim(substr(l.body, length(split_part(l.body, E'\n\n', 1)) + 1)), ''),
  underwrite_declined_by = l.actor_id,
  underwrite_declined_at = l.created_at
from last l
where d.id = l.deal_id and d.underwrite_decline_reason is null;

update public.deals d set
  underwrite_decline_reason = btrim(substring(d.notes from 'Underwrite decline reason: ([^\n]+)'))
where d.underwrite_decline_reason is null
  and d.notes ~ 'Underwrite decline reason: [^\n]+';
