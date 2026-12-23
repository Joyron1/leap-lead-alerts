-- Audit of 2026-12-24.
-- 1. The bot's figures now follow the same rules as the dashboard and Leap's own Accepted column: a CPA lead
--    counts as accepted (and is shown separately). 'unverified' = reported by a browser but unknown to Leap;
--    leap-sync sets it and nothing counts it.
-- Daily aggregation by local calendar day (default: Leap's Pacific day)
create or replace function public.lead_summary(p_day date, p_tz text default 'America/Los_Angeles')
returns jsonb language sql stable security definer set search_path = public as $$
with base as (
  select status, payout,
         (status in ('accepted', 'cpa')) as ok
  from public.leap_leads
  where status in ('accepted', 'rejected', 'cpa', 'pending')
    and (coalesce(client_ts, received_at) at time zone p_tz)::date = p_day
)
select jsonb_build_object(
  'day', p_day,
  'total', (select count(*) from base),
  'accepted', (select count(*) from base where ok),
  'cpa', (select count(*) from base where status = 'cpa'),
  'rejected', (select count(*) from base where status = 'rejected'),
  'other', (select count(*) from base where not ok and status <> 'rejected'),
  'earnings', (select coalesce(sum(payout), 0) from base where ok)
);
$$;
revoke all on function public.lead_summary(date, text) from public, anon, authenticated;

-- Range aggregation (bot commands /week /month /top /domain /state)
create or replace function public.lead_range_summary(
  p_from date, p_to date, p_tz text default 'America/Los_Angeles',
  p_domain text default null, p_state text default null, p_top int default 5)
returns jsonb language sql stable security definer set search_path = public as $$
with base as (
  select coalesce(nullif(state, ''), '?') as state, domain, status, payout, loan_range,
         (coalesce(client_ts, received_at) at time zone p_tz)::date as d,
         (status in ('accepted', 'cpa')) as ok
  from public.leap_leads
  where status in ('accepted', 'rejected', 'cpa', 'pending')
    and (coalesce(client_ts, received_at) at time zone p_tz)::date between p_from and p_to
    and (p_domain is null or domain ilike '%' || p_domain || '%')
    and (p_state is null or state = upper(p_state))
)
select jsonb_build_object(
  'from', p_from, 'to', p_to,
  'total', (select count(*) from base),
  'accepted', (select count(*) from base where ok),
  'cpa', (select count(*) from base where status = 'cpa'),
  'rejected', (select count(*) from base where status = 'rejected'),
  'earnings', (select coalesce(sum(payout), 0) from base where ok),
  'active_days', (select count(distinct d) from base),
  'by_domain', (select coalesce(jsonb_agg(x order by e desc, n desc), '[]'::jsonb) from (
      select jsonb_build_object('name', domain, 'n', count(*), 'accepted', count(*) filter (where ok), 'earnings', coalesce(sum(payout) filter (where ok),0)) x,
             coalesce(sum(payout) filter (where ok),0) e, count(*) n from base group by domain order by e desc, n desc limit p_top) t),
  'by_state', (select coalesce(jsonb_agg(x order by e desc, n desc), '[]'::jsonb) from (
      select jsonb_build_object('name', state, 'n', count(*), 'accepted', count(*) filter (where ok), 'earnings', coalesce(sum(payout) filter (where ok),0)) x,
             coalesce(sum(payout) filter (where ok),0) e, count(*) n from base group by state order by e desc, n desc limit p_top) t),
  'by_loan', (select coalesce(jsonb_agg(x order by n desc), '[]'::jsonb) from (
      select jsonb_build_object('name', coalesce(loan_range, '?'), 'n', count(*), 'accepted', count(*) filter (where ok), 'earnings', coalesce(sum(payout) filter (where ok),0)) x, count(*) n
      from base group by loan_range order by n desc limit p_top) t),
  'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'n', n, 'earnings', e) order by d), '[]'::jsonb) from (
      select d, count(*) n, coalesce(sum(payout) filter (where ok),0) e from base group by d) t)
);
$$;
revoke all on function public.lead_range_summary(date, date, text, text, text, int) from public, anon, authenticated;

-- 2. Per-site watchdog: ignore unverified leads.
create or replace function public.site_lead_activity(days int default 60)
returns table (domain text, n bigint, last_ts timestamptz)
language sql stable security definer set search_path = public as $$
  select domain, count(*), max(client_ts)
  from public.leap_leads
  where client_ts > now() - make_interval(days => days) and coalesce(domain, '') <> '' and status in ('accepted', 'rejected', 'cpa', 'pending')
  group by domain
$$;
revoke all on function public.site_lead_activity(int) from public, anon, authenticated;
grant execute on function public.site_lead_activity(int) to service_role;

-- 3. Privileges nobody uses. RLS already returned no rows, but TRUNCATE is not covered by RLS, and a table with
--    no policies should not be readable at all if a policy is ever added by mistake.
revoke all on public.app_secrets, public.dashboard_users from anon, authenticated;
revoke all on public.leap_leads, public.leap_daily_stats from anon;
revoke trigger, references, truncate on public.leap_leads, public.leap_daily_stats, public.withdrawals,
  public.push_subscriptions, public.ibkr_cash_tx from authenticated;

-- 4. The daily statistics mirror read leaptheory.com, which has answered with a Cloudflare challenge since
--    2026-12-11, so the job failed every day. leap_daily_stats stays: it is the only record of the days before
--    2026-06-18, and everything later is computed from leap_leads.
select cron.unschedule(jobid) from cron.job where jobname = 'leap_stats_daily';
