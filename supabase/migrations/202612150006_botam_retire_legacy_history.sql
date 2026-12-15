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
