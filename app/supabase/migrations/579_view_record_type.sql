-- 579: saved_views record_type facet (lib/saved-views.ts).

update public.saved_views
   set config = jsonb_set(
     coalesce(config, '{}'::jsonb),
     '{record_type}',
     to_jsonb(case when screen in ('people', 'buyers') then 'contact'
                   when screen = 'deals' then 'deal'
                   else screen end))
 where not (coalesce(config, '{}'::jsonb) ? 'record_type');
