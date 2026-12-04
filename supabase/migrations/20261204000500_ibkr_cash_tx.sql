-- Cash movements from the IBKR Activity Flex query (Cash Transactions section): deposits/withdrawals,
-- dividends, withholding tax, interest, fees. Deposits let the portfolio page compute a real return
-- (value change minus money put in) to compare with the S&P 500. Admins only, like the rest of the portfolio.
-- No bank or account details: a deposit's description is not stored.
create table if not exists public.ibkr_cash_tx (
  tx_id text primary key,
  day date not null,
  type text not null,
  currency text not null,
  amount numeric not null,        -- signed, row currency (+ in, - out)
  amount_base numeric not null,   -- signed, account base currency
  symbol text,
  description text,
  fetched_at timestamptz not null default now()
);
create index if not exists ibkr_cash_tx_day on public.ibkr_cash_tx (day);
alter table public.ibkr_cash_tx enable row level security;
drop policy if exists ibkr_cash_tx_read on public.ibkr_cash_tx;
create policy ibkr_cash_tx_read on public.ibkr_cash_tx for select to authenticated using (public.is_dashboard_admin());
revoke all on public.ibkr_cash_tx from anon;
revoke insert, update, delete, truncate on public.ibkr_cash_tx from authenticated;
grant select on public.ibkr_cash_tx to authenticated;
