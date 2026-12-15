-- Retire legacy Firebase mirroring and history/participation logging.
-- Historical rows were purged manually before this migration was committed.

revoke execute on function public.botam_mirror_firebase_cut(text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.cleanup_expired_boss_cut_records()
  from public, anon, authenticated;

do $$
declare j record;
begin
  for j in
    select jobid from cron.job
    where jobname = 'cleanup-expired-boss-cut-records'
  loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

drop trigger if exists trg_cut_record_history on public.cut_records;
drop trigger if exists trg_manage_cut_record on public.cut_records;
drop trigger if exists trigger_log_boss_cut_activity on public.cut_records;
drop trigger if exists trg_update_monthly_participation on public.member_activity_log;

revoke all privileges on table
  public.cut_record_history,
  public.cut_records,
  public.member_activity_log,
  public.monthly_participation_summary,
  public.presence,
  public.game_chat_command_logs,
  public.push_delivery_log
from public, anon, authenticated;

-- Remove unused admin/legacy RPC endpoints; admin writes now go through the
-- authenticated botam-admin-api Edge Function.
revoke execute on function public.admin_reset_all_boss_times() from public, anon, authenticated;
revoke execute on function public.admin_save_boss_base_times(jsonb) from public, anon, authenticated;
revoke execute on function public.admin_save_weekly_loot_schedule(jsonb) from public, anon, authenticated;
revoke execute on function public.admin_set_boss_respawn_multiplier(numeric) from public, anon, authenticated;
revoke execute on function public.admin_set_member_access_status(uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_set_member_status(uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_set_selected_boss_multipliers(uuid[], numeric) from public, anon, authenticated;
revoke execute on function public.admin_set_selected_boss_multipliers(jsonb) from public, anon, authenticated;

revoke execute on function public.botam_replace_live_cuts(jsonb) from public, anon, authenticated;
revoke execute on function public.botam_replace_weekly_loot_schedule(jsonb) from public, anon, authenticated;
revoke execute on function public.botam_sync_firebase_bosses(jsonb) from public, anon, authenticated;
revoke execute on function public.botam_sync_fixed_schedule(jsonb) from public, anon, authenticated;
revoke execute on function public.botam_update_firebase_cut(text, timestamptz) from public, anon, authenticated;
revoke execute on function public.botam_upsert_firebase_boss(jsonb) from public, anon, authenticated;

-- Keep these helper functions available to authenticated RLS policies only.
revoke execute on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to authenticated;
revoke execute on function public.is_approved_member() from public, anon, authenticated;
grant execute on function public.is_approved_member() to authenticated;

-- Trigger-only functions are not callable through the Data API.
revoke execute on function public.create_user_alert_settings() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.log_boss_cut_activity() from public, anon, authenticated;
revoke execute on function public.log_cut_record_change() from public, anon, authenticated;
revoke execute on function public.manage_cut_record() from public, anon, authenticated;
revoke execute on function public.update_monthly_participation() from public, anon, authenticated;
