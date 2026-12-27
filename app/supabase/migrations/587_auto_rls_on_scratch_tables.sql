-- 587: Row level security turns on by itself for tables made in the SQL editor.

create or replace function public.rls_on_scratch_tables() returns event_trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $fn$
declare r record;
begin
  for r in select * from pg_event_trigger_ddl_commands() where command_tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO') loop
    if r.schema_name = 'public' and split_part(r.object_identity, '.', 2) ~ '^"?(_backup_|_wave|_tmp_)' then
      execute format('alter table %s enable row level security', r.object_identity);
    end if;
  end loop;
end;
$fn$;
revoke all on function public.rls_on_scratch_tables() from public, anon, authenticated;

drop event trigger if exists rls_on_scratch_tables;
create event trigger rls_on_scratch_tables on ddl_command_end
  when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
  execute function public.rls_on_scratch_tables();
