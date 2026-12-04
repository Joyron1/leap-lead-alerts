-- Per-site lead activity for leap-sync's per-site watchdog: how many leads each domain brought in the
-- last `days` days and when its latest one arrived. Service role only (called by the function).
create or replace function public.site_lead_activity(days int default 60)
returns table (domain text, n bigint, last_ts timestamptz)
language sql stable security definer set search_path = public as $$
  select domain, count(*), max(client_ts)
  from public.leap_leads
  where client_ts > now() - make_interval(days => days) and domain is not null
  group by domain
$$;
revoke all on function public.site_lead_activity(int) from public, anon, authenticated;
grant execute on function public.site_lead_activity(int) to service_role;
