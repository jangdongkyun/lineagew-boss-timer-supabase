-- Purge old pg_cron and pg_net diagnostics left by retired push polling.
delete from cron.job_run_details
where command ilike '%boss-push%' or command ilike '%cleanup_expired_boss_cut_records%';
delete from net._http_response;
