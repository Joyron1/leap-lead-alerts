-- Bank of Israel representative USD→ILS rate, one row per rate date (filled by the fx-rate function).
-- The dashboard's $ / ₪ switch uses the newest row. Readable by every dashboard user; written only by
-- the function (service role).
create table if not exists public.fx_rates (
  day          date primary key,                 -- the rate's date (Israel)
  usd_ils      numeric not null,
  published_at timestamptz not null,             -- Bank of Israel's lastUpdate
  fetched_at   timestamptz not null default now()
);

alter table public.fx_rates enable row level security;
revoke all on public.fx_rates from anon, authenticated;
grant select on public.fx_rates to authenticated;
drop policy if exists dashboard_read on public.fx_rates;
create policy dashboard_read on public.fx_rates for select to authenticated using (public.is_dashboard_user());

-- The rate is published once per Israeli business day, usually around 15:30 Israel time.
-- Hourly 06:05-17:05 UTC, Sunday to Friday, picks it up within the hour.
do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname = 'fx_rate_hourly' loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

select cron.schedule('fx_rate_hourly', '5 6-17 * * 0-5', $$
  select net.http_post(url := 'https://tipuzwoirrzlibplmbji.supabase.co/functions/v1/fx-rate',
    headers := jsonb_build_object('content-type','application/json','x-cron-key',(select value from public.app_secrets where key='cron_key')),
    body := '{}'::jsonb, timeout_milliseconds := 30000) $$);
