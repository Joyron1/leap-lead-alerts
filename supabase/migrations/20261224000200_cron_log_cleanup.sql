-- pg_cron never prunes its run log (165k rows, 80 MB by 2026-12-24, on a free-tier database). Keep two weeks.
select cron.schedule('cron_log_cleanup', '25 3 * * *',
  $$delete from cron.job_run_details where start_time < now() - interval '14 days'$$);
