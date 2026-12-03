-- Daily written briefing per held stock for the dashboard's stock page (filled by ibkr-sync {"summary":true}).
-- Text is written by Claude from public market data only; it is information, never buy/sell advice.
create table if not exists public.ibkr_summaries (
  symbol       text primary key,
  price        text not null,                    -- what the price did
  news         text not null,                    -- what the recent news says
  earnings     text not null,                    -- the next quarterly report
  model        text not null default '',
  generated_at timestamptz not null default now()
);
alter table public.ibkr_account add column if not exists summary_error text;

alter table public.ibkr_summaries enable row level security;
revoke all on public.ibkr_summaries from anon, authenticated;
grant select on public.ibkr_summaries to authenticated;
drop policy if exists admin_read on public.ibkr_summaries;
create policy admin_read on public.ibkr_summaries for select to authenticated using (public.is_dashboard_admin());

-- Weekdays 21:40 UTC: after the US close in both summer (20:00 UTC) and winter (21:00 UTC).
do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname = 'ibkr_summary_daily' loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

select cron.schedule('ibkr_summary_daily', '40 21 * * 1-5', $$
  select net.http_post(url := 'https://tipuzwoirrzlibplmbji.supabase.co/functions/v1/ibkr-sync',
    headers := jsonb_build_object('content-type','application/json','x-cron-key',(select value from public.app_secrets where key='cron_key')),
    body := '{"summary":true,"cron":true}'::jsonb, timeout_milliseconds := 150000) $$);
