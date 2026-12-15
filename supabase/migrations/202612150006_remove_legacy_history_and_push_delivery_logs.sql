-- Remove legacy historical/activity data; keep current live cuts and boss settings.
delete from public.cut_record_history;
delete from public.cut_records;
delete from public.member_activity_log;
delete from public.monthly_participation_summary;
delete from public.presence;
delete from public.game_chat_command_logs;

-- Push delivery history is not part of the product; keep subscriptions and
-- the one-shot queue only until dispatch claims it.
drop table if exists public.push_delivery_log;

-- Explicitly keep retired Firebase bridge RPCs unavailable to browser roles.
revoke all on function public.botam_mirror_firebase_cut(text,timestamptz) from public, anon, authenticated;
revoke all on function public.botam_update_firebase_cut(text,timestamptz) from public, anon, authenticated;
