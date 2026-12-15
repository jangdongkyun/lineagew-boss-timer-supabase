-- One-shot spawn scheduling for Supabase-only boss cut records.
-- Applied to project jswekbrsjkylrwhgvvre on 2026-12-15.

create table if not exists public.boss_spawn_push_jobs (
  boss_id uuid primary key references public.bosses(id) on delete cascade,
  cut_at timestamptz not null,
  cut_input_at timestamptz not null,
  spawn_at timestamptz not null,
  run_at timestamptz not null,
  cron_job_id bigint,
  dispatch_request_id bigint,
  status text not null default 'pending'
    check (status in ('pending','sending','sent','skipped','cancelled','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text
);

alter table public.boss_spawn_push_jobs enable row level security;
revoke all on public.boss_spawn_push_jobs from anon, authenticated;
grant all on public.boss_spawn_push_jobs to service_role;

create or replace function public.botam_fire_boss_spawn_push(
  p_boss_id uuid,
  p_cut_input_at timestamptz
) returns void
language plpgsql
security definer
set search_path = public, cron, net, vault, pg_temp
as $$
declare
  v_job_id bigint;
  v_secret text;
  v_request_id bigint;
begin
  select cron_job_id into v_job_id
  from public.boss_spawn_push_jobs
  where boss_id = p_boss_id
    and cut_input_at = p_cut_input_at
    and status = 'pending';
  if not found then return; end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'boss_push_cron_secret'
  limit 1;

  if coalesce(v_secret, '') = '' then
    update public.boss_spawn_push_jobs
      set status = 'failed', last_error = 'Missing Vault secret boss_push_cron_secret',
          cron_job_id = null, updated_at = now()
    where boss_id = p_boss_id and cut_input_at = p_cut_input_at;
    if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
    return;
  end if;

  select net.http_post(
    url := 'https://jswekbrsjkylrwhgvvre.supabase.co/functions/v1/boss-spawn-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    body := jsonb_build_object('boss_id', p_boss_id::text, 'cut_input_at', p_cut_input_at::text)
  ) into v_request_id;

  if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
  update public.boss_spawn_push_jobs
    set cron_job_id = null, dispatch_request_id = v_request_id, updated_at = now()
  where boss_id = p_boss_id and cut_input_at = p_cut_input_at;
end;
$$;

create or replace function public.botam_schedule_boss_spawn_push(p_boss_id uuid)
returns void
language plpgsql
security definer
set search_path = public, cron, net, vault, pg_temp
as $$
declare
  v_boss public.bosses%rowtype;
  v_cut public.botam_live_cuts%rowtype;
  v_spawn_at timestamptz;
  v_run_at timestamptz;
  v_old_job_id bigint;
  v_new_job_id bigint;
  v_cron_expr text;
  v_command text;
begin
  select cron_job_id into v_old_job_id
  from public.boss_spawn_push_jobs where boss_id = p_boss_id;
  if v_old_job_id is not null then perform cron.unschedule(v_old_job_id); end if;

  select * into v_boss from public.bosses where id = p_boss_id;
  select * into v_cut from public.botam_live_cuts where boss_id = p_boss_id;

  if not found or v_cut.boss_id is null then
    delete from public.boss_spawn_push_jobs where boss_id = p_boss_id;
    return;
  end if;

  if v_boss.id is null or not v_boss.is_active
     or v_boss.respawn_hours is null or v_boss.respawn_hours <= 0
     or (v_boss.timer_reset_at is not null and v_cut.cut_at <= v_boss.timer_reset_at) then
    insert into public.boss_spawn_push_jobs (
      boss_id, cut_at, cut_input_at, spawn_at, run_at, cron_job_id, status, updated_at
    ) values (
      p_boss_id, v_cut.cut_at, v_cut.cut_input_at, v_cut.cut_at, v_cut.cut_at, null, 'cancelled', now()
    )
    on conflict (boss_id) do update set
      cut_at=excluded.cut_at, cut_input_at=excluded.cut_input_at,
      spawn_at=excluded.spawn_at, run_at=excluded.run_at, cron_job_id=null,
      status='cancelled', updated_at=now(), last_error=null;
    return;
  end if;

  v_spawn_at := v_cut.cut_at + (v_boss.respawn_hours * interval '1 hour');
  if v_spawn_at <= now() then
    insert into public.boss_spawn_push_jobs (
      boss_id, cut_at, cut_input_at, spawn_at, run_at, cron_job_id, status, updated_at
    ) values (
      p_boss_id, v_cut.cut_at, v_cut.cut_input_at, v_spawn_at, v_spawn_at, null, 'skipped', now()
    )
    on conflict (boss_id) do update set
      cut_at=excluded.cut_at, cut_input_at=excluded.cut_input_at,
      spawn_at=excluded.spawn_at, run_at=excluded.run_at, cron_job_id=null,
      status='skipped', updated_at=now(), last_error=null;
    return;
  end if;

  -- pg_cron calendar schedules have minute precision. Round up rather than fire early.
  v_run_at := date_trunc('minute', v_spawn_at);
  if v_run_at < v_spawn_at or v_run_at <= date_trunc('minute', now()) then
    v_run_at := v_run_at + interval '1 minute';
  end if;
  if v_run_at <= date_trunc('minute', now()) then
    v_run_at := date_trunc('minute', now()) + interval '1 minute';
  end if;

  insert into public.boss_spawn_push_jobs (
    boss_id, cut_at, cut_input_at, spawn_at, run_at, cron_job_id, status,
    dispatch_request_id, sent_at, last_error, updated_at
  ) values (
    p_boss_id, v_cut.cut_at, v_cut.cut_input_at, v_spawn_at, v_run_at, null, 'pending',
    null, null, null, now()
  )
  on conflict (boss_id) do update set
    cut_at=excluded.cut_at, cut_input_at=excluded.cut_input_at,
    spawn_at=excluded.spawn_at, run_at=excluded.run_at, cron_job_id=null,
    dispatch_request_id=null, status='pending', sent_at=null, last_error=null, updated_at=now();

  v_cron_expr := format(
    '%s %s %s %s *',
    extract(minute from v_run_at at time zone 'UTC')::integer,
    extract(hour from v_run_at at time zone 'UTC')::integer,
    extract(day from v_run_at at time zone 'UTC')::integer,
    extract(month from v_run_at at time zone 'UTC')::integer
  );
  v_command := format(
    'select public.botam_fire_boss_spawn_push(%L::uuid, %L::timestamptz);',
    p_boss_id::text, v_cut.cut_input_at::text
  );
  v_new_job_id := cron.schedule('botam-spawn-' || replace(p_boss_id::text, '-', ''), v_cron_expr, v_command);
  update public.boss_spawn_push_jobs set cron_job_id=v_new_job_id, updated_at=now()
  where boss_id=p_boss_id and cut_input_at=v_cut.cut_input_at;
end;
$$;

create or replace function public.botam_live_cuts_schedule_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    perform public.botam_schedule_boss_spawn_push(old.boss_id);
    return old;
  end if;
  perform public.botam_schedule_boss_spawn_push(new.boss_id);
  return new;
end;
$$;

drop trigger if exists trg_botam_live_cuts_schedule_spawn on public.botam_live_cuts;
create trigger trg_botam_live_cuts_schedule_spawn
after insert or update of cut_at, cut_input_at or delete
on public.botam_live_cuts
for each row execute function public.botam_live_cuts_schedule_trigger();

create or replace function public.botam_boss_settings_reschedule_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.botam_schedule_boss_spawn_push(new.id);
  return new;
end;
$$;

drop trigger if exists trg_botam_boss_settings_reschedule_spawn on public.bosses;
create trigger trg_botam_boss_settings_reschedule_spawn
after update of respawn_hours, is_active, timer_reset_at
on public.bosses
for each row
when (
  old.respawn_hours is distinct from new.respawn_hours
  or old.is_active is distinct from new.is_active
  or old.timer_reset_at is distinct from new.timer_reset_at
)
execute function public.botam_boss_settings_reschedule_trigger();

create or replace function public.botam_register_boss_cut(
  p_boss_id uuid,
  p_cut_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.botam_live_cuts%rowtype;
begin
  if p_boss_id is null or p_cut_at is null then raise exception '보스 또는 컷 시각이 없습니다.'; end if;
  if p_cut_at > now() then raise exception '미래 시각은 컷으로 등록할 수 없습니다.'; end if;
  if not exists (select 1 from public.bosses where id=p_boss_id and is_active=true) then
    raise exception '등록할 수 있는 보스를 찾지 못했습니다.';
  end if;
  insert into public.botam_live_cuts (boss_id,cut_at,cut_input_at,updated_at)
  values (p_boss_id,p_cut_at,now(),now())
  on conflict (boss_id) do update set
    cut_at=excluded.cut_at,cut_input_at=excluded.cut_input_at,updated_at=now()
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

revoke all on function public.botam_register_boss_cut(uuid,timestamptz) from public;
grant execute on function public.botam_register_boss_cut(uuid,timestamptz) to anon,authenticated;

create or replace function public.botam_claim_boss_spawn_push(
  p_boss_id uuid,
  p_cut_input_at timestamptz
) returns setof public.boss_spawn_push_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.boss_spawn_push_jobs%rowtype;
begin
  update public.boss_spawn_push_jobs
    set status='sending',updated_at=now()
  where boss_id=p_boss_id and cut_input_at=p_cut_input_at
    and status='pending' and run_at <= now()
  returning * into v_row;
  if not found then return; end if;
  return next v_row;
end;
$$;

revoke all on function public.botam_claim_boss_spawn_push(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.botam_claim_boss_spawn_push(uuid,timestamptz) to service_role;

grant select on public.botam_live_cuts to anon,authenticated;

-- Internal trigger/cron functions must never be exposed as public RPC endpoints.
revoke all on function public.botam_fire_boss_spawn_push(uuid,timestamptz) from public,anon,authenticated;
revoke all on function public.botam_schedule_boss_spawn_push(uuid) from public,anon,authenticated;
revoke all on function public.botam_live_cuts_schedule_trigger() from public,anon,authenticated;
revoke all on function public.botam_boss_settings_reschedule_trigger() from public,anon,authenticated;
