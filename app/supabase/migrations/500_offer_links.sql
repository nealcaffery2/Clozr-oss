-- 500: Offer email: Accept offer and Counter from a link, no login.

create table if not exists public.offer_links (
  token uuid primary key default gen_random_uuid(),
  workspace_id bigint not null references public.workspaces(id) on delete cascade,
  seller_id bigint not null references public.sellers(id) on delete cascade,
  deal_id bigint references public.deals(id) on delete set null,
  amount numeric not null check (amount > 0),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  response text check (response in ('accepted', 'countered')),
  counter_amount numeric,
  responded_at timestamptz
);
create index if not exists offer_links_seller_idx on public.offer_links (seller_id);

alter table public.offer_links enable row level security;
drop policy if exists offer_links_member on public.offer_links;
create policy offer_links_member on public.offer_links for all to authenticated
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));

-- What the public page shows: the house, the amount, who it is from, and any answer already given.
create or replace function public.offer_link_view(p_token uuid)
returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'address', coalesce(nullif(concat_ws(', ', pr.line1, nullif(concat_ws(' ', pr.city, pr.state, pr.zip), '')), ''), 'the property'),
    'amount', l.amount,
    'company', coalesce(w.name, 'Acme Homes'),
    'rep', coalesce(nullif(pf.full_name, ''), split_part(u.email, '@', 1)),
    'response', l.response,
    'counter_amount', l.counter_amount,
    'responded_at', l.responded_at)
  from public.offer_links l
  join public.workspaces w on w.id = l.workspace_id
  left join public.deals d on d.id = l.deal_id
  left join public.sellers s on s.id = l.seller_id
  left join public.properties pr on pr.id = coalesce(d.property_id, s.property_id)
  left join auth.users u on u.id = l.created_by
  left join public.profiles pf on pf.id = l.created_by
  where l.token = p_token;
$$;

create or replace function public.offer_link_respond(p_token uuid, p_action text, p_amount numeric default null, p_note text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  l public.offer_links%rowtype;
  v_addr text;
  v_sort integer;
  v_offer bigint;
  v_owner uuid;
  v_who uuid;
  v_sub boolean;
  v_title text;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 1000), '');
  money text;
begin
  select * into l from public.offer_links where token = p_token for update;
  if not found then raise exception 'offer link not found' using errcode = 'P0002'; end if;
  if l.response = 'accepted' then return public.offer_link_view(p_token); end if;
  if p_action not in ('accept', 'counter') then raise exception 'action must be accept or counter' using errcode = '22023'; end if;
  if p_action = 'counter' and (p_amount is null or p_amount <= 0 or p_amount >= 100000000) then
    raise exception 'counter amount is required' using errcode = '22023';
  end if;

  select coalesce(pr.line1, 'the property') into v_addr
    from public.sellers s
    left join public.deals d on d.id = l.deal_id
    left join public.properties pr on pr.id = coalesce(d.property_id, s.property_id)
   where s.id = l.seller_id;
  select owner_id into v_owner from public.workspaces where id = l.workspace_id;
  -- A partner submission (the deal has its own lead_stage) moves; the partner contact does not.
  v_sub := l.deal_id is not null and exists (select 1 from public.deals where id = l.deal_id and lead_stage is not null);
  v_who := coalesce(l.created_by, v_owner);
  money := to_char(l.amount, 'FM$999,999,999');
  if v_who is not null then perform set_config('clozr.actor', v_who::text, true); end if;

  if p_action = 'accept' then
    select id into v_offer from public.offers
     where seller_id = l.seller_id and deal_id is not distinct from l.deal_id and buyer_id is null
       and direction = 'outbound' and amount = l.amount
     order by created_at desc limit 1;
    if v_offer is null then
      insert into public.offers (workspace_id, seller_id, deal_id, direction, status, amount, basis, created_by, responded_at)
      values (l.workspace_id, l.seller_id, l.deal_id, 'outbound', 'Accepted', l.amount, 'Accepted from the offer email', v_who, now());
    else
      update public.offers set status = 'Accepted', responded_at = now(), updated_at = now() where id = v_offer;
    end if;
    -- offers_after_write clears the actor on its way out.
    if v_who is not null then perform set_config('clozr.actor', v_who::text, true); end if;

    select st.sort into v_sort from public.sellers s join public.seller_stages st on st.label = s.lead_stage where s.id = l.seller_id;
    if not v_sub and (v_sort is null or v_sort < 155) then
      update public.sellers set lead_stage = 'Offer Accepted' where id = l.seller_id;
    end if;
    if v_sub then
      update public.deals set lead_stage = 'Offer Accepted', updated_at = now()
       where id = l.deal_id and lead_stage in ('New Submission', 'Lead', 'Underwriting', 'Underwriting - Need Info', 'Underwriting Complete',
                                               'Offer Made', 'Pending Response', 'Underwrite Declined', 'Offer Declined');
    end if;

    update public.offer_links set response = 'accepted', responded_at = now() where token = p_token;
    v_title := 'Offer accepted ' || money || ' · ' || v_addr;
    insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, actor_id)
    values (l.workspace_id, 'seller', l.seller_id, 'offer', v_title, coalesce(v_note, 'Accepted from the offer email.'), v_who);
    if l.deal_id is not null then
      insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, actor_id)
      values (l.workspace_id, 'deal', l.deal_id, 'offer', v_title, coalesce(v_note, 'Accepted from the offer email.'), v_who);
    end if;
    insert into public.notifications (workspace_id, user_id, category, title, body, seller_id, deal_id)
    select l.workspace_id, x.uid, 'Offer', v_title, 'Get the contract out.' || coalesce(' Their note: ' || v_note, ''), l.seller_id, l.deal_id
      from (select distinct unnest(array[l.created_by, v_owner]) as uid) x where x.uid is not null;
    insert into public.tasks (workspace_id, seller_id, deal_id, title, task_type, priority, due_at, assigned_to, created_by, notes)
    values (l.workspace_id, l.seller_id, l.deal_id, 'Get the contract out: ' || v_addr || ' accepted at ' || money, 'Contract', 'high', now(), v_who, v_who,
            'Accepted from the offer email.' || coalesce(' Their note: ' || v_note, ''));
  else
    insert into public.offers (workspace_id, seller_id, deal_id, direction, status, amount, notes, created_by)
    values (l.workspace_id, l.seller_id, l.deal_id, 'inbound', 'countered', p_amount,
            'Countered from the offer email (our offer ' || money || ').' || coalesce(' ' || v_note, ''), v_who);

    select st.sort into v_sort from public.sellers s join public.seller_stages st on st.label = s.lead_stage where s.id = l.seller_id;
    if not v_sub and (v_sort is null or v_sort < 135) then
      update public.sellers set lead_stage = 'Pending Response' where id = l.seller_id;
    end if;
    if v_sub then
      update public.deals set lead_stage = 'Pending Response', updated_at = now()
       where id = l.deal_id and lead_stage in ('New Submission', 'Lead', 'Underwriting', 'Underwriting - Need Info', 'Underwriting Complete', 'Offer Made');
    end if;

    update public.offer_links set response = 'countered', counter_amount = p_amount, responded_at = now() where token = p_token;
    v_title := 'Counter ' || to_char(p_amount, 'FM$999,999,999') || ' on ' || v_addr || ' (our offer ' || money || ')';
    insert into public.notifications (workspace_id, user_id, category, title, body, seller_id, deal_id)
    select l.workspace_id, x.uid, 'Offer', v_title, coalesce('Their note: ' || v_note, 'Countered from the offer email.'), l.seller_id, l.deal_id
      from (select distinct unnest(array[l.created_by, v_owner]) as uid) x where x.uid is not null;
  end if;

  perform set_config('clozr.actor', '', true);
  return public.offer_link_view(p_token);
end $$;

revoke execute on function public.offer_link_view(uuid) from public;
revoke execute on function public.offer_link_respond(uuid, text, numeric, text) from public;
grant execute on function public.offer_link_view(uuid) to anon, authenticated;
grant execute on function public.offer_link_respond(uuid, text, numeric, text) to anon, authenticated;
