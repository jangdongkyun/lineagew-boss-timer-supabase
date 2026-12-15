-- Weekly loot boss admin push scheduling (3 minutes before and at spawn).
-- Applied to Supabase project jswekbrsjkylrwhgvvre on 2026-12-15.

create table if not exists public.weekly_loot_push_jobs (
  schedule_id uuid not null references public.weekly_loot_schedule(id) on delete cascade,
  alert_type text not null check (alert_type in ('3m','spawn')),
  scheduled_at timestamptz not null,
  spawn_at timestamptz not null,
  run_at timestamptz not null,
  cron_job_id bigint,
  status text not null default 'pending' check (status in ('pending','sending','sent','skipped','failed')),
  updated_at timestamptz not null default now(),
  primary key (schedule_id, alert_type)
);
alter table public.weekly_loot_push_jobs enable row level security;
revoke all on public.weekly_loot_push_jobs from anon, authenticated;
grant all on public.weekly_loot_push_jobs to service_role;

create or replace function public.botam_schedule_weekly_loot_push(p_schedule_id uuid,p_alert_type text)
returns void language plpgsql security definer
set search_path = public, cron, net, vault, pg_temp
as $$
declare
  v_schedule public.weekly_loot_schedule%rowtype;
  v_old_job_id bigint;
  v_spawn_at timestamptz;
  v_event_at timestamptz;
  v_run_at timestamptz;
  v_local_now timestamp;
  v_target_date date;
  v_cron_expr text;
  v_command text;
  v_new_job_id bigint;
begin
  if p_alert_type not in ('3m','spawn') then raise exception 'Invalid weekly loot alert type'; end if;
  select * into v_schedule from public.weekly_loot_schedule where id=p_schedule_id;
  if not found then
    select cron_job_id into v_old_job_id from public.weekly_loot_push_jobs
      where schedule_id=p_schedule_id and alert_type=p_alert_type;
    if v_old_job_id is not null then perform cron.unschedule(v_old_job_id); end if;
    delete from public.weekly_loot_push_jobs where schedule_id=p_schedule_id and alert_type=p_alert_type;
    return;
  end if;
  select cron_job_id into v_old_job_id from public.weekly_loot_push_jobs
    where schedule_id=p_schedule_id and alert_type=p_alert_type;
  if v_old_job_id is not null then perform cron.unschedule(v_old_job_id); end if;

  v_local_now := now() at time zone 'Asia/Seoul';
  v_target_date := v_local_now::date
    + ((v_schedule.day_of_week - extract(dow from v_local_now)::integer + 7) % 7);
  v_spawn_at := (v_target_date + v_schedule.spawn_time) at time zone 'Asia/Seoul';
  if v_spawn_at <= now() then v_spawn_at := v_spawn_at + interval '7 days'; end if;
  v_event_at := case when p_alert_type='3m' then v_spawn_at - interval '3 minutes' else v_spawn_at end;
  if v_event_at <= now() then
    v_spawn_at := v_spawn_at + interval '7 days';
    v_event_at := v_event_at + interval '7 days';
  end if;

  v_run_at := date_trunc('minute',v_event_at);
  if v_run_at < v_event_at or v_run_at <= date_trunc('minute',now()) then
    v_run_at := v_run_at + interval '1 minute';
  end if;
  if v_run_at <= date_trunc('minute',now()) then v_run_at := date_trunc('minute',now()) + interval '1 minute'; end if;

  insert into public.weekly_loot_push_jobs(schedule_id,alert_type,scheduled_at,spawn_at,run_at,cron_job_id,status,updated_at)
  values(p_schedule_id,p_alert_type,v_event_at,v_spawn_at,v_run_at,null,'pending',now())
  on conflict(schedule_id,alert_type) do update set
    scheduled_at=excluded.scheduled_at,spawn_at=excluded.spawn_at,run_at=excluded.run_at,
    cron_job_id=null,status='pending',updated_at=now();

  v_cron_expr := format('%s %s %s %s *',
    extract(minute from v_run_at at time zone 'UTC')::integer,
    extract(hour from v_run_at at time zone 'UTC')::integer,
    extract(day from v_run_at at time zone 'UTC')::integer,
    extract(month from v_run_at at time zone 'UTC')::integer);
  v_command := format('select public.botam_fire_weekly_loot_push(%L::uuid,%L::text,%L::timestamptz);',
    p_schedule_id::text,p_alert_type,v_event_at::text);
  v_new_job_id := cron.schedule('botam-weekly-'||replace(p_schedule_id::text,'-','')||'-'||p_alert_type,v_cron_expr,v_command);
  update public.weekly_loot_push_jobs set cron_job_id=v_new_job_id,updated_at=now()
    where schedule_id=p_schedule_id and alert_type=p_alert_type;
end;
$$;

create or replace function public.botam_fire_weekly_loot_push(p_schedule_id uuid,p_alert_type text,p_scheduled_at timestamptz)
returns void language plpgsql security definer
set search_path = public, cron, net, vault, pg_temp
as $$
declare v_job_id bigint; v_secret text; v_request_id bigint;
begin
  select cron_job_id into v_job_id from public.weekly_loot_push_jobs
    where schedule_id=p_schedule_id and alert_type=p_alert_type
      and scheduled_at=p_scheduled_at and status='pending';
  if not found then return; end if;
  if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
  update public.weekly_loot_push_jobs set cron_job_id=null,updated_at=now()
    where schedule_id=p_schedule_id and alert_type=p_alert_type and scheduled_at=p_scheduled_at;
  select decrypted_secret into v_secret from vault.decrypted_secrets
    where name='boss_push_cron_secret' limit 1;
  if coalesce(v_secret,'')='' then
    update public.weekly_loot_push_jobs set status='failed',updated_at=now()
      where schedule_id=p_schedule_id and alert_type=p_alert_type and scheduled_at=p_scheduled_at;
    return;
  end if;
  select net.http_post(
    url:='https://jswekbrsjkylrwhgvvre.supabase.co/functions/v1/boss-spawn-push',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret',v_secret),
    body:=jsonb_build_object('weekly_schedule_id',p_schedule_id::text,
      'weekly_alert_type',p_alert_type,'weekly_scheduled_at',p_scheduled_at::text)
  ) into v_request_id;
end;
$$;

create or replace function public.botam_claim_weekly_loot_push(p_schedule_id uuid,p_alert_type text,p_scheduled_at timestamptz)
returns setof public.weekly_loot_push_jobs language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_row public.weekly_loot_push_jobs%rowtype;
begin
  update public.weekly_loot_push_jobs set status='sending',updated_at=now()
    where schedule_id=p_schedule_id and alert_type=p_alert_type
      and scheduled_at=p_scheduled_at and status='pending' and run_at<=now()
    returning * into v_row;
  if not found then return; end if;
  return next v_row;
end;
$$;

create or replace function public.botam_weekly_loot_schedule_trigger()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform public.botam_schedule_weekly_loot_push(new.id,'3m');
  perform public.botam_schedule_weekly_loot_push(new.id,'spawn');
  return new;
end;
$$;

create or replace function public.botam_weekly_loot_schedule_delete_trigger()
returns trigger language plpgsql security definer
set search_path = public, cron, pg_temp
as $$
declare v_job record;
begin
  for v_job in select cron_job_id from public.weekly_loot_push_jobs where schedule_id=old.id loop
    if v_job.cron_job_id is not null then perform cron.unschedule(v_job.cron_job_id); end if;
  end loop;
  delete from public.weekly_loot_push_jobs where schedule_id=old.id;
  return old;
end;
$$;

drop trigger if exists trg_botam_weekly_loot_push_schedule on public.weekly_loot_schedule;
create trigger trg_botam_weekly_loot_push_schedule
after insert or update of day_of_week,spawn_time,boss_name on public.weekly_loot_schedule
for each row execute function public.botam_weekly_loot_schedule_trigger();

drop trigger if exists trg_botam_weekly_loot_push_schedule_delete on public.weekly_loot_schedule;
create trigger trg_botam_weekly_loot_push_schedule_delete
before delete on public.weekly_loot_schedule
for each row execute function public.botam_weekly_loot_schedule_delete_trigger();

revoke all on function public.botam_schedule_weekly_loot_push(uuid,text) from public,anon,authenticated;
revoke all on function public.botam_fire_weekly_loot_push(uuid,text,timestamptz) from public,anon,authenticated;
revoke all on function public.botam_claim_weekly_loot_push(uuid,text,timestamptz) from public,anon,authenticated;
revoke all on function public.botam_weekly_loot_schedule_trigger() from public,anon,authenticated;
revoke all on function public.botam_weekly_loot_schedule_delete_trigger() from public,anon,authenticated;
grant execute on function public.botam_schedule_weekly_loot_push(uuid,text) to service_role;
grant execute on function public.botam_claim_weekly_loot_push(uuid,text,timestamptz) to service_role;

do $$
declare v_id uuid;
begin
  for v_id in select id from public.weekly_loot_schedule loop
    perform public.botam_schedule_weekly_loot_push(v_id,'3m');
    perform public.botam_schedule_weekly_loot_push(v_id,'spawn');
  end loop;
end;
$$;
