-- Today's IBKR executions (Trade Confirmation Flex query), filled by ibkr-sync {"trades":true}.
-- The dashboard applies trades dated after ibkr_account.report_date on top of the daily Flex holdings,
-- so a buy or sale shows up within minutes instead of the next morning. Kept 14 days. Admins only.
create table if not exists public.ibkr_trades (
  exec_id     text primary key,
  conid       text not null,
  symbol      text not null,
  description text not null default '',
  asset_class text not null default '',
  currency    text not null default 'USD',
  multiplier  numeric not null default 1,
  quantity    numeric not null,                 -- signed: + bought, - sold
  price       numeric not null,
  net_cash    numeric,                          -- trade currency: - paid, + received (after commission)
  trade_date  date not null,
  trade_time  text,                             -- IBKR's clock (US Eastern), HH:MM:SS
  fetched_at  timestamptz not null default now()
);
create index if not exists ibkr_trades_date on public.ibkr_trades (trade_date);
alter table public.ibkr_account add column if not exists trades_error text;
alter table public.ibkr_account add column if not exists trades_at timestamptz;

alter table public.ibkr_trades enable row level security;
revoke all on public.ibkr_trades from anon, authenticated;
grant select on public.ibkr_trades to authenticated;
drop policy if exists admin_read on public.ibkr_trades;
create policy admin_read on public.ibkr_trades for select to authenticated using (public.is_dashboard_admin());

-- Every 5 minutes, weekdays 13:00-23:59 UTC: the US session plus most of pre/after-hours, summer and winter.
do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname = 'ibkr_trades_5min' loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

select cron.schedule('ibkr_trades_5min', '*/5 13-23 * * 1-5', $$
  select net.http_post(url := 'https://tipuzwoirrzlibplmbji.supabase.co/functions/v1/ibkr-sync',
    headers := jsonb_build_object('content-type','application/json','x-cron-key',(select value from public.app_secrets where key='cron_key')),
    body := '{"trades":true,"cron":true}'::jsonb, timeout_milliseconds := 90000) $$);
