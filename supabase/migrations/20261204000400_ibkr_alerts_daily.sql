-- Stock push alerts sent (so each goes out once) and the portfolio's value at each day's close.

-- (symbol, US day, kind): kind = move5 / move10 (daily move from yesterday's close) or earnings
-- (report on `day`). Written and read by ibkr-sync only.
create table if not exists public.ibkr_alerts (
  symbol  text not null,
  day     date not null,
  kind    text not null,
  sent_at timestamptz not null default now(),
  primary key (symbol, day, kind)
);
alter table public.ibkr_alerts enable row level security;
revoke all on public.ibkr_alerts from anon, authenticated;

-- One row per IBKR report day: IBKR's NAV (base currency) and cash at the close, plus the S&P 500 close.
create table if not exists public.ibkr_daily (
  day  date primary key,
  nav  numeric not null,
  cash numeric,
  spx  numeric
);
alter table public.ibkr_daily enable row level security;
revoke all on public.ibkr_daily from anon, authenticated;
grant select on public.ibkr_daily to authenticated;
drop policy if exists admin_read on public.ibkr_daily;
create policy admin_read on public.ibkr_daily for select to authenticated using (public.is_dashboard_admin());
