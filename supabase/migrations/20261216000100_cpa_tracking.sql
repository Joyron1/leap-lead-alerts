-- CPA leads and one shared "announced" moment (2026-12-16).
--
-- Leap has a third final status besides accepted/rejected: "cpa" (stored with $0; Leap may pay it
-- later). The owner wants to see how many CPA leads arrive, how many are later paid, and how long
-- that took. Stamped by a trigger so it holds whoever writes the row (leap-sync, lead-alert, a backfill):
--   cpa_at   first moment the row was stored with status 'cpa'
--   paid_at  first moment a row with cpa_at got a payout above $0 (the conversion)
-- announced_at is set by lead-alert / leap-sync when they announce a lead (claimed atomically, so a lead
-- is announced once). Web Push and the dashboard's live toast key off it, so all three channels agree on
-- when a lead is announced and on what it was at that moment ($0 and CPA leads look different from paid ones).

alter table public.leap_leads add column if not exists cpa_at timestamptz;
alter table public.leap_leads add column if not exists paid_at timestamptz;
alter table public.leap_leads add column if not exists announced_at timestamptz;

create or replace function public.leap_leads_cpa_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'cpa' and new.cpa_at is null then new.cpa_at := now(); end if;
  if new.cpa_at is not null and new.paid_at is null and coalesce(new.payout, 0) > 0 then new.paid_at := now(); end if;
  return new;
end $$;
revoke all on function public.leap_leads_cpa_stamp() from public, anon, authenticated;

drop trigger if exists leap_leads_cpa on public.leap_leads;
create trigger leap_leads_cpa
  before insert or update of status, payout on public.leap_leads
  for each row execute function public.leap_leads_cpa_stamp();

-- Leads announced before this change count as announced (older than an hour, so nothing pushes again).
update public.leap_leads set announced_at = coalesce(client_ts, received_at)
 where telegram_sent and announced_at is null and coalesce(client_ts, received_at) < now() - interval '1 hour';

-- Web Push: once when a lead is announced (same moment as Telegram), and once when a CPA lead that was
-- announced gets paid. Rows older than 30 minutes never push on announce, so a late catch-up stays quiet;
-- silent backfills never set announced_at and stamp digested_at, so they never push either.
-- Any failure here is swallowed: a notification problem must never block storing a lead.
create or replace function public.push_on_final_lead() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_key text; v_kind text;
begin
  if new.announced_at is not null and (tg_op = 'INSERT' or old.announced_at is null)
     and coalesce(new.client_ts, new.received_at) > now() - interval '30 minutes' then
    v_kind := 'lead';
  elsif tg_op = 'UPDATE' and new.paid_at is not null and old.paid_at is null
     and new.announced_at is not null and new.digested_at is null then
    v_kind := 'paid';
  end if;
  if v_kind is not null and exists (select 1 from public.push_subscriptions) then
    begin
      select value into v_key from public.app_secrets where key = 'cron_key';
      perform net.http_post(
        url := 'https://tipuzwoirrzlibplmbji.supabase.co/functions/v1/push-send',
        headers := jsonb_build_object('content-type', 'application/json', 'x-cron-key', v_key),
        body := jsonb_build_object('lead_id', new.lead_id, 'kind', v_kind),
        timeout_milliseconds := 20000);
    exception when others then
      raise warning 'push_on_final_lead: %', sqlerrm;
    end;
  end if;
  return new;
end $$;
revoke all on function public.push_on_final_lead() from public, anon, authenticated;

drop trigger if exists leap_leads_push on public.leap_leads;
create trigger leap_leads_push
  after insert or update of announced_at, paid_at on public.leap_leads
  for each row execute function public.push_on_final_lead();
