-- 498: Vendors get their own link fields instead of URLs buried in notes.

alter table public.vendors add column if not exists website text;
alter table public.vendors add column if not exists submission_url text;

update public.vendors
set website = (regexp_match(notes, 'Website:\s*(https?://[^\s|]+)', 'i'))[1],
    notes = nullif(btrim(regexp_replace(notes, '\s*\|\s*Website:\s*https?://[^\s|]+|Website:\s*https?://[^\s|]+\s*\|?\s*', '', 'i')), '')
where website is null and notes ~* 'Website:\s*https?://';

update public.vendors
set submission_url = (regexp_match(notes, '(https?://[^\s|)\]]*(jotform|typeform|forms\.gle|docs\.google\.com/forms|submit|submission|portal)[^\s|)\]]*)', 'i'))[1]
where submission_url is null and notes ~* 'https?://[^\s|)\]]*(jotform|typeform|forms\.gle|docs\.google\.com/forms|submit|submission|portal)';
