-- Enable Supabase Realtime for the tables used by the app's live UI.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='botam_live_cuts') then
    alter publication supabase_realtime add table public.botam_live_cuts;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='bosses') then
    alter publication supabase_realtime add table public.bosses;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='fixed_boss_schedule') then
    alter publication supabase_realtime add table public.fixed_boss_schedule;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='weekly_loot_schedule') then
    alter publication supabase_realtime add table public.weekly_loot_schedule;
  end if;
end $$;
