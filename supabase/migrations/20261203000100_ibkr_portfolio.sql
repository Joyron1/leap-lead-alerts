-- IBKR portfolio mirror for the dashboard's "תיק" page (read-only; filled by the ibkr-sync function).
-- Holdings come once a day from the IBKR Flex Web Service; last_price is refreshed during US market
-- hours from a public quote source. No account number or personal detail is stored.
create table if not exists public.ibkr_positions (
  conid        text primary key,                 -- IBKR contract id
  symbol       text not null,
  description  text not null default '',
  asset_class  text not null default '',         -- STK, OPT, BOND, FUND ...
  currency     text not null default 'USD',
  quantity     numeric not null,
  multiplier   numeric not null default 1,
  cost_basis   numeric,                          -- total cost, position currency
  close_price  numeric,                          -- IBKR's price at the close of report_date
  fx_to_base   numeric not null default 1,
  report_date  date,
  last_price   numeric,                          -- latest quote (null = only the closing price is known)
  prev_close   numeric,
  quote_at     timestamptz,
  updated_at   timestamptz not null default now()
);

create table if not exists public.ibkr_account (
  id            int primary key default 1 check (id = 1),   -- single row
  base_currency text not null default 'USD',
  cash          numeric,
  nav_reported  numeric,                         -- IBKR's own total at the close of report_date
  report_date   date,
  synced_at     timestamptz,
  sync_error    text,
  sync_error_at timestamptz,
  quote_error   text
);

alter table public.ibkr_positions enable row level security;
alter table public.ibkr_account enable row level security;
revoke all on public.ibkr_positions, public.ibkr_account from anon, authenticated;
grant select on public.ibkr_positions, public.ibkr_account to authenticated;

-- Investments are the owners' business: admins only, viewers get zero rows.
drop policy if exists admin_read on public.ibkr_positions;
create policy admin_read on public.ibkr_positions for select to authenticated using (public.is_dashboard_admin());
drop policy if exists admin_read on public.ibkr_account;
create policy admin_read on public.ibkr_account for select to authenticated using (public.is_dashboard_admin());

-- Schedules (UTC). Safe to re-run: jobs with these names are replaced.
do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname in ('ibkr_flex_daily', 'ibkr_quotes_2min') loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

-- Holdings: Tuesday-Saturday mornings, after IBKR has produced the previous business day's statement,
-- and once more later in case the first try was too early.
select cron.schedule('ibkr_flex_daily', '20 6,11 * * 2-6', $$
  select net.http_post(url := 'https://tipuzwoirrzlibplmbji.supabase.co/functions/v1/ibkr-sync',
    headers := jsonb_build_object('content-type','application/json','x-cron-key',(select value from public.app_secrets where key='cron_key')),
    body := '{"flex":true,"cron":true}'::jsonb, timeout_milliseconds := 90000) $$);

-- Prices: every 2 minutes on weekdays, 13:00-21:59 UTC (covers 09:30-16:00 New York in summer and winter).
select cron.schedule('ibkr_quotes_2min', '*/2 13-21 * * 1-5', $$
  select net.http_post(url := 'https://tipuzwoirrzlibplmbji.supabase.co/functions/v1/ibkr-sync',
    headers := jsonb_build_object('content-type','application/json','x-cron-key',(select value from public.app_secrets where key='cron_key')),
    body := '{"quotes":true,"cron":true}'::jsonb, timeout_milliseconds := 50000) $$);
