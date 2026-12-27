-- 536: the deal a queued buyer is being called about.

alter table public.call_queue_items
  add column if not exists deal_id bigint references public.deals(id) on delete set null;

drop policy if exists call_queue_items_update on public.call_queue_items;
create policy call_queue_items_update on public.call_queue_items for update to authenticated
  using (user_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
  with check (user_id = (select auth.uid()) and public.is_workspace_member(workspace_id));

grant update (deal_id) on public.call_queue_items to authenticated;
