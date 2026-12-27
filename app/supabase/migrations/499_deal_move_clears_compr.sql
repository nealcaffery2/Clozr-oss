-- 499: A deal moved to another house keeps nothing COMPR said about the old
-- one.

create or replace function public.deals_move_clears_compr()
returns trigger
language plpgsql
as $$
begin
  new.underwriting_url := case when new.underwriting_url ~* 'thecompr\.(com|ai)/' then null else new.underwriting_url end;
  new.compr_report_url := null;
  new.compr_lead_id := null;
  new.compr_underwritten_at := null;
  new.compr_cma_url := null;
  new.buyer_report_url := case when new.buyer_report_url ~* 'thecompr\.(com|ai)/' then null else new.buyer_report_url end;
  new.marketing_url := case when new.marketing_url ~* 'thecompr\.(com|ai)/' then null else new.marketing_url end;
  new.hero_image_url := case when new.hero_image_url ~* 'thecompr\.(com|ai)/api/photo' then null else new.hero_image_url end;
  new.arv := null; new.arv_low := null; new.arv_high := null;
  new.rehab := null; new.mao := null;
  new.mao_wholesale := null; new.mao_institutional := null;
  new.wholesale_offer := case when new.offer_low_set_at is null then null else new.wholesale_offer end;
  new.institutional_offer := case when new.offer_high_set_at is null then null else new.institutional_offer end;
  new.underwrite_confidence := null; new.underwrite_comp_count := null; new.underwrite_condition := null;
  new.underwrite_status := null; new.underwrite_red_flags := null;
  new.compr_photos_synced_at := null; new.compr_sweep_tries := 0;
  return new;
end $$;

drop trigger if exists deals_move_clears_compr on public.deals;
create trigger deals_move_clears_compr
  before update of property_id on public.deals
  for each row
  when (old.property_id is not null and new.property_id is distinct from old.property_id)
  execute function public.deals_move_clears_compr();

-- COMPR's graded copies of the old house's photos (the submitter's own links stay; the re-run grades them again).
create or replace function public.deals_move_drops_compr_photos()
returns trigger
language plpgsql
as $$
begin
  delete from public.deal_files
  where deal_id = new.id and source = 'compr' and url ~* 'thecompr\.(com|ai)/api/photo';
  return null;
end $$;

drop trigger if exists deals_move_drops_compr_photos on public.deals;
create trigger deals_move_drops_compr_photos
  after update of property_id on public.deals
  for each row
  when (old.property_id is not null and new.property_id is distinct from old.property_id)
  execute function public.deals_move_drops_compr_photos();

-- /r/<address slug>-<lead id> to /r/<lead id>, with the new -p<property> suffix (migration 178).
create or replace function public.compr_report_lead_link(p_url text)
returns text
language sql
immutable
as $$
  select case
    when p_url ~* '^https?://[^/]*thecompr\.(com|ai)/r/[^/?#]+-(clozr-w[0-9]+-[ds][0-9]+-[0-9]{4}-[0-9]{2}-[0-9]{2}(-p[0-9]+)?|app-[0-9]{10,}|podio-[0-9]+-[a-z0-9]+)([/?#].*)?$'
    then regexp_replace(p_url,
      '^(https?://[^/]*thecompr\.(com|ai)/r/)[^/?#]+-(clozr-w[0-9]+-[ds][0-9]+-[0-9]{4}-[0-9]{2}-[0-9]{2}(-p[0-9]+)?|app-[0-9]{10,}|podio-[0-9]+-[a-z0-9]+)(([/?#].*)?)$',
      '\1\3\5', 'i')
    else p_url
  end
$$;
