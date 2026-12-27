-- 538: a buyer another rep has already talked to stays with that rep.

create or replace function public.call_reached_person(
  p_status text, p_duration integer, p_disposition text, p_transcript text, p_segments jsonb
) returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_status, '') in ('completed', 'answered')
    and coalesce(p_duration, 0) >= 20
    and coalesce(p_disposition, '') !~* '^(voicemail|no answer or voicemail|call screened|incomplete|wrong number)'
    and (
      coalesce(p_disposition, '') ~* '^(follow up|not interested|hostile|callback requested|qualified|appointment|offer|contract|dead lead|do not call|dnc)'
      or (t.txt is not null and t.far_words >= 10 and t.txt !~* (
        '(voice ?mail|mailbox|at the tone|after the (tone|beep)|record your|'
        || 'leave (me |us |a |your )?(detailed |brief )?(message|name|number)|not available|unavailable|'
        || 'can''?t (take|come to|get to)|you(''ve| have) reached|stay on the line|press (pound|star|one|two|[0-9])|'
        || 'out of range|get back to you|is not in service|has been (changed|disconnected))'))
      or (t.txt is null and coalesce(p_duration, 0) >= 90 and coalesce(p_disposition, '') !~* '^no answer')
    )
  from (
    select
      coalesce(
        nullif(trim(coalesce(p_transcript, '')), ''),
        (select string_agg(s->>'text', ' ')
           from jsonb_array_elements(case when jsonb_typeof(p_segments) = 'array' then p_segments else '[]'::jsonb end) s)
      ) as txt,
      case
        when jsonb_typeof(p_segments) = 'array' and jsonb_array_length(p_segments) > 0 then (
          select coalesce(sum(array_length(regexp_split_to_array(trim(coalesce(s->>'text', '')), '\s+'), 1)), 0)
            from jsonb_array_elements(p_segments) s
           where coalesce(s->>'speaker', '') <> 'rep')
        -- No speakers to tell apart: half the words, at a guess, are theirs.
        else coalesce(array_length(regexp_split_to_array(nullif(trim(coalesce(p_transcript, '')), ''), '\s+'), 1), 0) / 2
      end as far_words
  ) t
$$;

-- For the buyers asked about: who else has called them, and whose they are.
--   called_by   the other rep who called them last (any call, answered or not)
--   talked_by   set when their most recent conversation was with another rep;
--               null when nobody reached them, or you were the last to
--   white_flag  on the list the team calls together: never held
-- Only buyers another rep has called come back. Reads calls the caller may
-- not see row by row, so it is security definer and checks membership itself.
create or replace function public.buyers_spoken_for(
  p_workspace bigint, p_buyer_ids bigint[], p_days integer default 90
) returns table (buyer_id bigint, called_by uuid, talked_by uuid, talked_at timestamptz, white_flag boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with calls as (
    select c.buyer_id, c.rep_id, c.occurred_at,
           public.call_reached_person(c.status, c.duration_s, c.disposition, c.transcript, c.transcript_segments) as talked
      from public.communications c
     where public.is_workspace_member(p_workspace)
       and c.workspace_id = p_workspace
       and c.channel = 'call'
       and c.rep_id is not null
       and c.buyer_id = any(p_buyer_ids)
       and c.occurred_at > now() - make_interval(days => greatest(coalesce(p_days, 90), 1))
  ),
  last_talk as (
    select distinct on (buyer_id) buyer_id, rep_id, occurred_at
      from calls where talked
     order by buyer_id, occurred_at desc
  ),
  last_other as (
    select distinct on (buyer_id) buyer_id, rep_id
      from calls where rep_id <> (select auth.uid())
     order by buyer_id, occurred_at desc
  )
  select o.buyer_id,
         o.rep_id,
         case when t.rep_id <> (select auth.uid()) then t.rep_id end,
         case when t.rep_id <> (select auth.uid()) then t.occurred_at end,
         (b.vip or coalesce(b.buyer_type, '') = 'fund' or coalesce(b.tags, '{}'::text[]) && array['white-flag', 'White Flag', 'white flag'])
    from last_other o
    join public.buyers b on b.id = o.buyer_id
    left join last_talk t on t.buyer_id = o.buyer_id
$$;

revoke all on function public.buyers_spoken_for(bigint, bigint[], integer) from public;
grant execute on function public.buyers_spoken_for(bigint, bigint[], integer) to authenticated;
