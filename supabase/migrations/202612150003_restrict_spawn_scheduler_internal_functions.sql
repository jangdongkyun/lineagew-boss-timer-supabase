-- Keep scheduler internals callable only from their owning trigger/cron execution context.
revoke all on function public.botam_fire_boss_spawn_push(uuid,timestamptz) from public,anon,authenticated;
revoke all on function public.botam_schedule_boss_spawn_push(uuid) from public,anon,authenticated;
revoke all on function public.botam_live_cuts_schedule_trigger() from public,anon,authenticated;
revoke all on function public.botam_boss_settings_reschedule_trigger() from public,anon,authenticated;
