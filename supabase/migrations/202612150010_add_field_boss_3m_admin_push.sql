-- Schedule administrator web-push notifications 3 minutes before field-boss spawn.
-- Applied to project jswekbrsjkylrwhgvvre on 2026-12-15.

create table if not exists public.boss_spawn_push_3m_jobs (
  boss_id uuid primary key references public.bosses(id) on delete cascade,
  cut_at timestamptz not null,
  cut_input_at timestamptz not null,
  spawn_at timestamptz not null,
  run_at timestamptz not null,
  cron_job_id bigint,
  dispatch_request_id bigint,
  status text not null default 'pending',
  sent_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.boss_spawn_push_3m_jobs enable row level security;
revoke all on public.boss_spawn_push_3m_jobs from anon, authenticated;
grant all on public.boss_spawn_push_3m_jobs to service_role;

create or replace function public.botam_claim_boss_spawn_push_3m(p_boss_id uuid,p_cut_input_at timestamptz)
returns setof public.boss_spawn_push_3m_jobs
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_row public.boss_spawn_push_3m_jobs%rowtype;
begin
 update public.boss_spawn_push_3m_jobs set status='sending',updated_at=now()
 where boss_id=p_boss_id and cut_input_at=p_cut_input_at and status='pending' and run_at<=now()
 returning * into v_row;
 if not found then return; end if;
 return next v_row;
end;
$$;

create or replace function public.botam_fire_boss_spawn_push_3m(p_boss_id uuid,p_cut_input_at timestamptz)
returns void language plpgsql security definer
set search_path=public,cron,net,vault,pg_temp
as $$
declare v_job_id bigint; v_secret text; v_request_id bigint;
begin
 select cron_job_id into v_job_id from public.boss_spawn_push_3m_jobs
 where boss_id=p_boss_id and cut_input_at=p_cut_input_at and status='pending';
 if not found then return; end if;
 select decrypted_secret into v_secret from vault.decrypted_secrets
 where name='boss_push_cron_secret' limit 1;
 if coalesce(v_secret,'')='' then
   update public.boss_spawn_push_3m_jobs set status='failed',last_error='Missing cron secret',updated_at=now()
   where boss_id=p_boss_id and cut_input_at=p_cut_input_at;
   if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
   return;
 end if;
 select net.http_post(
   url:='https://jswekbrsjkylrwhgvvre.supabase.co/functions/v1/boss-spawn-push',
   headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret',v_secret),
   body:=jsonb_build_object('boss_id',p_boss_id::text,'cut_input_at',p_cut_input_at::text,'alert_type','3m')
 ) into v_request_id;
 if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
 update public.boss_spawn_push_3m_jobs set cron_job_id=null,dispatch_request_id=v_request_id,updated_at=now()
 where boss_id=p_boss_id and cut_input_at=p_cut_input_at;
end;
$$;

create or replace function public.botam_schedule_boss_spawn_push_3m(p_boss_id uuid)
returns void language plpgsql security definer
set search_path=public,cron,pg_temp
as $$
declare
 v_boss public.bosses%rowtype; v_cut public.botam_live_cuts%rowtype;
 v_spawn_at timestamptz; v_event_at timestamptz; v_run_at timestamptz;
 v_old_job_id bigint; v_new_job_id bigint; v_cron_expr text; v_command text;
begin
 select cron_job_id into v_old_job_id from public.boss_spawn_push_3m_jobs where boss_id=p_boss_id;
 if v_old_job_id is not null then perform cron.unschedule(v_old_job_id); end if;
 select * into v_boss from public.bosses where id=p_boss_id;
 select * into v_cut from public.botam_live_cuts where boss_id=p_boss_id;
 if not found or v_cut.boss_id is null or v_boss.id is null
   or not v_boss.is_active or v_boss.respawn_hours is null or v_boss.respawn_hours<=0
   or (v_boss.timer_reset_at is not null and v_cut.cut_at<=v_boss.timer_reset_at) then
   delete from public.boss_spawn_push_3m_jobs where boss_id=p_boss_id; return;
 end if;
 v_spawn_at:=v_cut.cut_at+(v_boss.respawn_hours*interval '1 hour');
 v_event_at:=v_spawn_at-interval '3 minutes';
 if v_event_at<=now() then delete from public.boss_spawn_push_3m_jobs where boss_id=p_boss_id; return; end if;
 v_run_at:=date_trunc('minute',v_event_at);
 if v_run_at<v_event_at or v_run_at<=date_trunc('minute',now()) then v_run_at:=v_run_at+interval '1 minute'; end if;
 if v_run_at<=date_trunc('minute',now()) then v_run_at:=date_trunc('minute',now())+interval '1 minute'; end if;
 insert into public.boss_spawn_push_3m_jobs(boss_id,cut_at,cut_input_at,spawn_at,run_at,cron_job_id,dispatch_request_id,status,sent_at,last_error,updated_at)
 values(p_boss_id,v_cut.cut_at,v_cut.cut_input_at,v_spawn_at,v_run_at,null,null,'pending',null,null,now())
 on conflict(boss_id) do update set cut_at=excluded.cut_at,cut_input_at=excluded.cut_input_at,
 spawn_at=excluded.spawn_at,run_at=excluded.run_at,cron_job_id=null,dispatch_request_id=null,
 status='pending',sent_at=null,last_error=null,updated_at=now();
 v_cron_expr:=format('%s %s %s %s *',
 extract(minute from v_run_at at time zone 'UTC')::integer,
 extract(hour from v_run_at at time zone 'UTC')::integer,
 extract(day from v_run_at at time zone 'UTC')::integer,
 extract(month from v_run_at at time zone 'UTC')::integer);
 v_command:=format('select public.botam_fire_boss_spawn_push_3m(%L::uuid,%L::timestamptz);',p_boss_id::text,v_cut.cut_input_at::text);
 v_new_job_id:=cron.schedule('botam-3m-'||replace(p_boss_id::text,'-',''),v_cron_expr,v_command);
 update public.boss_spawn_push_3m_jobs set cron_job_id=v_new_job_id,updated_at=now()
 where boss_id=p_boss_id and cut_input_at=v_cut.cut_input_at;
end;
$$;

create or replace function public.botam_live_cuts_schedule_trigger()
returns trigger language plpgsql security definer set search_path=public,pg_temp
as $$
begin
 if tg_op='DELETE' then
   perform public.botam_schedule_boss_spawn_push(old.boss_id);
   perform public.botam_schedule_boss_spawn_push_3m(old.boss_id);
   return old;
 end if;
 perform public.botam_schedule_boss_spawn_push(new.boss_id);
 perform public.botam_schedule_boss_spawn_push_3m(new.boss_id);
 return new;
end;
$$;

create or replace function public.botam_boss_settings_reschedule_trigger()
returns trigger language plpgsql security definer set search_path=public,pg_temp
as $$
begin
 perform public.botam_schedule_boss_spawn_push(new.id);
 perform public.botam_schedule_boss_spawn_push_3m(new.id);
 return new;
end;
$$;

revoke all on function public.botam_claim_boss_spawn_push_3m(uuid,timestamptz) from public,anon,authenticated;
revoke all on function public.botam_fire_boss_spawn_push_3m(uuid,timestamptz) from public,anon,authenticated;
revoke all on function public.botam_schedule_boss_spawn_push_3m(uuid) from public,anon,authenticated;
grant execute on function public.botam_claim_boss_spawn_push_3m(uuid,timestamptz) to service_role;

do $$
declare v_id uuid;
begin
 for v_id in select id from public.bosses loop
   perform public.botam_schedule_boss_spawn_push_3m(v_id);
 end loop;
end;
$$;
