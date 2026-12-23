// leap-sync — Supabase Edge Function, every minute
// Reads Leap's leads for the last few days (Pacific) from the webmaster API and makes leap_leads match:
// inserts what the browser hook missed, corrects status / payout / site / time, and announces every lead
// nobody announced yet. Leap is the source of truth.
//
// {"from":"YYYY-MM-DD","till":"YYYY-MM-DD","alert":false}  silent backfill (the API keeps ~92 days)
// {"apiProbe":true,"from":...,"till":...}                  read-only look at the API, writes nothing
// {"quiet":true}                                           run the watchdogs now
//
// Secrets: LEAP_LOGIN_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID. Auth: x-cron-key header.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { errText, esc, fireMarks, formatLoan, getState, hasCronKey, localDate, minPayout, retry, setState, shiftDate, shortSite, supabase, tg } from "../_shared/common.ts";
import { apiLeads, fetchRange, type Lead } from "../_shared/leap.ts";

// ---------- alert text ----------
// accepted with money, accepted at $0 and cpa each look different (owner, 2026-12-16), so a $0 lead
// never reads like a paid one.
const FINAL = new Set(["accepted", "rejected", "cpa"]);
type Browser = { loan_range: string | null; loan_amount: number | null; pay_model: string | null };   // what only the visitor's browser knows
const siteLine = (l: Lead) => `🌐 ${l.domain ? esc(l.domain) : "(אתר לא ידוע)"}`;
function duration(ms: number) {
  const h = ms / 3600e3;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60e3))} דקות`;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)} שעות`;
  return `${(h / 24).toFixed(1)} ימים`;
}

function alertText(l: Lead, b: Browser | undefined, headline: string) {
  const s = l.status, usd = `$${l.earnings.toFixed(2)}`;
  let icon = "❌", title = "REJECTED", note = "";
  if (s === "accepted" && l.earnings > 0) { icon = "✅"; title = `ACCEPTED – ${usd}`; }
  else if (s === "accepted") { icon = "🟡"; title = "ACCEPTED – $0.00"; note = "Leap עוד לא רשמו תשלום על הליד הזה. אם יתווסף סכום, תגיע הודעת עדכון."; }
  else if (s === "cpa") { icon = "🟠"; title = "CPA – ממתין לתשלום"; note = "ליד CPA נרשם על $0 ומשולם רק אם הוא מומר. אם יתקבל עליו תשלום, תגיע הודעה."; }
  const loan = formatLoan(b?.loan_range, b?.loan_amount);
  return [
    `${icon} <b>${headline} – ${title}</b> ${fireMarks(l.earnings)}`.trim(),
    siteLine(l),
    `📍 ${esc(l.state || "?")}`,
    `💵 ${usd}${b?.pay_model ? ` (${esc(b.pay_model)})` : ""}`,
    ...(loan ? [`🏦 סכום מבוקש: ${esc(loan)}`] : []),
    `🆔 ${esc(l.id)}`,
    ...(note ? [`ℹ️ ${note}`] : []),
    `🔁 <i>נקלט מ-Leap (${l.clock} שעון קליפורניה)</i>`,
  ].join("\n");
}
function paidText(l: Lead) {
  return [
    `💰 <b>ליד CPA הומר לתשלום – $${l.earnings.toFixed(2)}</b> ${fireMarks(l.earnings)}`.trim(),
    siteLine(l),
    `📍 ${esc(l.state || "?")}`,
    `⏱️ הומר ${duration(Date.now() - Date.parse(l.ts))} אחרי שהליד נכנס`,
    `🆔 ${esc(l.id)}`,
  ].join("\n");
}

// ---------- sending, each message once ----------
// telegram_error doubles as the state of the message on its way: "<kind> sending <time>" while it is being
// sent, "<kind> failed ..." when Telegram refused it, null once delivered. So a message that failed, or
// whose run died half way, is picked up by a later run instead of being lost.
type Kind = "new" | "update" | "paid";
const SENDING_STALE_MS = 3 * 60e3;
const sending = (k: Kind) => `${k} sending ${new Date().toISOString()}`;
const textOf = (k: Kind, l: Lead, b?: Browser) => k === "paid" ? paidText(l) : alertText(l, b, k === "update" ? "עדכון לליד" : "ליד חדש");
async function deliver(k: Kind, l: Lead, b?: Browser): Promise<boolean> {
  let failed: string | null = null;
  try { await tg(textOf(k, l, b)); } catch (e) { failed = `${k} failed ${errText(e)}`; }
  const { error } = await supabase.from("leap_leads").update({ telegram_sent: !failed, telegram_error: failed }).eq("lead_id", l.id);
  if (error) console.error(`mark ${l.id}: ${error.message}`);
  return !failed;
}
// The kind of message still owed, or null when nothing is.
function owed(error: string | null): Kind | null {
  if (!error) return null;
  const kind = (error.match(/^(new|update|paid) /)?.[1] ?? "new") as Kind;
  const at = error.match(/sending (\S+)$/)?.[1];
  return at && Date.now() - Date.parse(at) < SENDING_STALE_MS ? null : kind;
}

// ---------- sync a date range ----------
// Every run re-reads the last few Leap days, because Leap changes payout and status after the day the
// lead came in (CPA conversions, late PPR credit).
const SYNC_DAYS_BACK = 3;
const ANNOUNCE_MAX_AGE_MS = 6 * 3600e3;     // never announce older leads as new (e.g. after an outage)
const ZERO_GRACE_MS = 3 * 60e3;             // Leap often sets the payout a minute after the status
const CLOCK_SLACK_MS = 10 * 60e3;
type Known = Browser & {
  lead_id: string; status: string; payout: number; domain: string | null; telegram_sent: boolean | null; telegram_error: string | null;
  announced_at: string | null; digested_at: string | null; cpa_at: string | null; client_ts: string | null; received_at: string;
};
const COLUMNS = "lead_id, status, payout, domain, client_ts, received_at, telegram_sent, telegram_error, announced_at, digested_at, cpa_at, loan_range, loan_amount, pay_model";

async function syncLead(l: Lead, k: Known | undefined, alert: boolean, min: number) {
  const did = { inserted: 0, updated: 0, alerted: 0 };
  const final = FINAL.has(l.status);
  let second: Kind | null = null;
  if (!k) {
    // The browser missed it. A silent run stamps it as digested so it never surfaces later in lead-digest.
    const { data, error } = await supabase.from("leap_leads").upsert({
      lead_id: l.id, domain: l.domain, page: "", state: l.state, status: final ? l.status : "pending", payout: l.earnings,
      pay_model: "", is_declined: false, source: "leap-sync", client_ts: l.ts, telegram_sent: false,
      digested_at: alert ? null : new Date().toISOString(),
    }, { onConflict: "lead_id", ignoreDuplicates: true }).select("lead_id");
    if (error) throw new Error(`insert ${l.id}: ${error.message}`);
    if (!data?.length) return did;              // the browser's ping landed this very second: next run
    did.inserted = 1;
  } else {
    const patch: Record<string, unknown> = {};
    const moneyMoved = Math.abs(Number(k.payout) - l.earnings) > 0.004;
    if (final && (moneyMoved || k.status !== l.status)) Object.assign(patch, { payout: l.earnings, status: l.status });
    if (!k.domain && l.domain) patch.domain = l.domain;
    // Leap's own time wins when ours is missing or far off (a visitor's wrong clock once moved a lead 17 days).
    if (!k.client_ts || Math.abs(Date.parse(k.client_ts) - Date.parse(l.ts)) > CLOCK_SLACK_MS) patch.client_ts = l.ts;
    // Already announced: worth a second message only when money appears where there was none.
    const bar = Math.max(min, 0.01);
    if (alert && final && k.announced_at && Number(k.payout) < bar && l.earnings >= bar && k.status !== "pending") {
      second = k.status === "cpa" || k.cpa_at ? "paid" : "update";
      patch.telegram_error = sending(second);
    }
    if (Object.keys(patch).length) {
      // Only if the row is still what we read: two overlapping runs must not both report the same change.
      const { data, error } = await supabase.from("leap_leads").update(patch)
        .eq("lead_id", l.id).eq("payout", k.payout).eq("status", k.status).select("lead_id");
      if (error) throw new Error(`update ${l.id}: ${error.message}`);
      if (!data?.length) return did;
      did.updated = 1;
    }
  }
  if (!alert || !final) return did;

  if (second) { if (await deliver(second, l, k)) did.alerted = 1; return did; }
  if (k?.announced_at || k?.telegram_sent) {
    const kind = owed(k.telegram_error);
    if (!kind || Date.now() - Date.parse(k.announced_at ?? "") > SYNC_DAYS_BACK * 864e5) return did;
    if (kind === "new" && Date.now() - Date.parse(l.ts) > ANNOUNCE_MAX_AGE_MS) return did;
    const { data } = await supabase.from("leap_leads").update({ telegram_error: sending(kind) })
      .eq("lead_id", l.id).eq("telegram_error", k.telegram_error).select("lead_id");
    if (data?.length && await deliver(kind, l, k)) did.alerted = 1;
    return did;
  }
  if (k?.digested_at) return did;
  const age = Date.now() - Date.parse(l.ts);
  if (age > ANNOUNCE_MAX_AGE_MS) return did;
  if (l.status === "accepted" && l.earnings === 0 && age < ZERO_GRACE_MS) return did;   // wait for the payout
  if (l.earnings < min) return did;                                                     // left to lead-digest
  // Whoever sets announced_at first (lead-alert or this function) sends the message.
  const { data } = await supabase.from("leap_leads").update({ announced_at: new Date().toISOString(), telegram_error: sending("new") })
    .eq("lead_id", l.id).is("announced_at", null).is("digested_at", null).eq("telegram_sent", false).select("lead_id");
  if (data?.length && await deliver("new", l, k)) did.alerted = 1;
  return did;
}

async function syncRange(from: string, till: string, alert: boolean) {
  const leads = await retry("leap api", () => fetchRange(from, till));
  leads.sort((a, b) => a.ts.localeCompare(b.ts));   // announce in the order they came in
  const known = new Map<string, Known>();
  for (let i = 0; i < leads.length; i += 200) {
    const ids = leads.slice(i, i + 200).map((l) => l.id);
    const rows = await retry("select known leads", async () => {
      const { data, error } = await supabase.from("leap_leads").select(COLUMNS).in("lead_id", ids);
      if (error) throw new Error(error.message);
      return (data ?? []) as Known[];
    });
    for (const r of rows) known.set(r.lead_id, r);
  }
  const min = await minPayout();
  const total = { inserted: 0, updated: 0, alerted: 0 };
  const statuses: Record<string, number> = {};
  const errors: string[] = [];
  for (const l of leads) {
    statuses[l.status] = (statuses[l.status] ?? 0) + 1;
    // One lead that cannot be written must not hold back the ones after it.
    try {
      const did = await syncLead(l, known.get(l.id), alert, min);
      total.inserted += did.inserted; total.updated += did.updated; total.alerted += did.alerted;
    } catch (e) { errors.push(errText(e)); }
  }
  if (errors.length) throw new Error(`${errors.length} leads not saved: ${errors[0]}`);
  return { from, till, inLeap: leads.length, statuses, ...total, ids: new Set(leads.map((l) => l.id)) };
}

// ---------- leads Leap does not know ----------
// The browser endpoint is public, so a made-up lead can reach the table. A real one is in Leap within
// seconds; what is still missing there after half an hour is marked 'unverified' and counted nowhere.
// If Leap lists it after all, the sync above puts the real status back. (90 days to 2026-12-24: 0 real cases.)
const UNVERIFIED_MAX = 20;
async function markUnverified(inLeap: Set<string>): Promise<number> {
  if (!inLeap.size) return 0;                     // an empty answer proves nothing
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const { data, error } = await supabase.from("leap_leads").select("lead_id")
    .gte("received_at", ago(48 * 3600e3)).lt("received_at", ago(30 * 60e3))
    .gte("client_ts", ago(48 * 3600e3)).neq("status", "unverified").limit(1000);
  if (error) throw new Error(`unverified: ${error.message}`);
  const ids = (data ?? []).map((r: { lead_id: string }) => r.lead_id).filter((id: string) => !inLeap.has(id));
  if (!ids.length) return 0;
  if (ids.length > UNVERIFIED_MAX) throw new Error(`${ids.length} leads of the last 48h are not in Leap's list; nothing was changed`);
  const { error: e2 } = await supabase.from("leap_leads").update({ status: "unverified", payout: 0 }).in("lead_id", ids);
  if (e2) throw new Error(`unverified: ${e2.message}`);
  console.warn("not in Leap:", ids.join(", "));
  return ids.length;
}

// ---------- error notifications ----------
// A single failed run is usually a transient gateway/network hiccup and self-heals a minute later,
// so we only alert after FAIL_STREAK consecutive failures (and at most once per 6h), and send a
// "recovered" message only if a failure was actually announced.
const FAIL_STREAK = 5;
async function readJson(key: string): Promise<Record<string, any>> {
  const raw = await getState(key);
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
}
// Sends and says whether it went out, so a state is only marked "told" when it was.
const told = (text: string) => tg(text).then(() => true, (e) => { console.error(errText(e)); return false; });

async function noteError(msg: string) {
  const st = await readJson("leap_sync_state");
  const now = Date.now();
  st.fail_count = (st.fail_count ?? 0) + 1;
  st.last_error = msg.slice(0, 500); st.last_error_at = now;
  if (st.fail_count >= FAIL_STREAK && (!st.notified_at || now - st.notified_at > 6 * 3600e3)) {
    const isAuth = /get-token|HTTP 40[13]|LEAP_LOGIN_KEY/i.test(msg);
    if (await told(`⚠️ <b>הסנכרון מול Leap נכשל ${st.fail_count} פעמים ברצף</b>\n${esc(msg.slice(0, 300))}\n\n${isAuth ? "נראה כמו בעיית התחברות ל-API של Leap. כדאי לבדוק שה-Login Key עדיין פעיל ב-Leap ושמור ב-Supabase כ-LEAP_LOGIN_KEY." : "כנראה תקלה זמנית ברשת/בשרת; אודיע כשזה חוזר לעבוד."}\nההתראות מהאתרים ממשיכות לעבוד כרגיל.`)) {
      st.notified_at = now; st.announced = true;
    }
  }
  await setState("leap_sync_state", JSON.stringify(st));
}
async function noteOk() {
  const st = await readJson("leap_sync_state");
  const still = st.announced && !(await told("✅ הסנכרון מול Leap חזר לעבוד."));
  await setState("leap_sync_state", JSON.stringify({ last_ok_at: Date.now(), fail_count: 0, ...(still ? { announced: true } : {}) }));
}

// ---------- liveness watchdog ----------
// The dangerous failure is the silent one: if the form on the sites breaks, every run still returns ok and
// noteError never fires. The only symptom is that leads stop arriving, so watch for that directly.
// Measured over the first 10 days: median gap between leads 28 min, p99 4.3h, longest 5.6h, hence 6h.
const QUIET_HOURS_DEFAULT = 6;
async function quietCheck(): Promise<boolean> {   // true = the whole network is silent
  const hours = Number((await getState("quiet_alert_hours")) || QUIET_HOURS_DEFAULT);
  if (!Number.isFinite(hours) || hours <= 0) return false; // 0 disables the watchdog
  const { data, error } = await supabase
    .from("leap_leads").select("client_ts").not("client_ts", "is", null).neq("status", "unverified")
    .order("client_ts", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`quiet check: ${error.message}`);
  if (!data?.client_ts) return false; // empty table: nothing to compare against

  const st = await readJson("quiet_alert_state");
  const now = Date.now();
  const idle = (now - Date.parse(data.client_ts)) / 3600e3;
  if (idle >= hours) {
    // Repeat at most every 6h so a long outage does not become its own flood.
    if (st.notified_at && now - st.notified_at < 6 * 3600e3) return true;
    if (await told([
      `🔕 <b>לא נכנסו לידים כבר ${idle.toFixed(1)} שעות</b>`,
      `הסף להתראה הוא ${hours} שעות.`,
      "",
      "כדאי לבדוק שהטופס באתרים עדיין נטען ושאפשר להתקדם בו.",
      "אודיע כשלידים יחזרו להיכנס.",
    ].join("\n"))) await setState("quiet_alert_state", JSON.stringify({ notified_at: now, announced: true }));
    return true;
  }
  if (st.announced && await told(`🔔 <b>הלידים חזרו להיכנס.</b>\nהאחרון לפני ${idle.toFixed(1)} שעות.`)) {
    await setState("quiet_alert_state", JSON.stringify({ recovered_at: now }));
  }
  return false;
}

// ---------- per-site watchdog ----------
// The network-wide watchdog cannot see one broken site while the others keep selling. Each busy site gets
// its own alarm: silent for SITE_QUIET_FACTOR times its usual gap (60-day average), and at least a day.
// Measured over 60 days (2026-12-04): the longest gap of every site with 60+ leads was 6-9 times its
// average gap, so 10 times would not have produced a false alarm. Quieter sites are too irregular to judge.
const SITE_MIN_LEADS = 60, SITE_WINDOW_DAYS = 60, SITE_QUIET_FACTOR = 10, SITE_QUIET_MIN_H = 24;
async function siteQuietCheck(networkQuiet: boolean) {
  const { data, error } = await supabase.rpc("site_lead_activity", { days: SITE_WINDOW_DAYS });
  if (error) throw new Error(`site_lead_activity: ${error.message}`);
  const st = await readJson("site_quiet_state") as Record<string, { notified_at: number }>;
  const now = Date.now();
  let changed = false;
  for (const r of (data ?? []) as { domain: string; n: number; last_ts: string }[]) {
    if (Number(r.n) < SITE_MIN_LEADS) continue;
    const meanGapH = SITE_WINDOW_DAYS * 24 / Number(r.n);
    const limitH = Math.max(SITE_QUIET_FACTOR * meanGapH, SITE_QUIET_MIN_H);
    const idleH = (now - Date.parse(r.last_ts)) / 3600e3;
    const prev = st[r.domain], name = esc(shortSite(r.domain));
    if (idleH >= limitH) {
      // The whole network being silent is the network watchdog's message; one per day per site at most.
      if (networkQuiet || (prev && now - prev.notified_at < 24 * 3600e3)) continue;
      if (!await told([
        `🔕 <b>${name}: אין לידים כבר ${idleH < 48 ? `${idleH.toFixed(0)} שעות` : `${(idleH / 24).toFixed(1)} ימים`}</b>`,
        `בדרך כלל ליד מגיע משם כל ${meanGapH < 24 ? `${meanGapH.toFixed(0)} שעות` : `${(meanGapH / 24).toFixed(1)} ימים`} בממוצע (${r.n} לידים ב-${SITE_WINDOW_DAYS} ימים), והאתרים האחרים ממשיכים להביא לידים.`,
        "",
        `כדאי לפתוח את https://${esc(r.domain)} ולבדוק שהטופס נטען ושאפשר להתקדם בו.`,
        "אודיע כשיגיע ממנו ליד.",
      ].join("\n"))) continue;
      st[r.domain] = { notified_at: now };
      changed = true;
    } else if (prev && await told(`🔔 <b>${name}: הלידים חזרו.</b>`)) {
      delete st[r.domain];
      changed = true;
    }
  }
  if (changed) await setState("site_quiet_state", JSON.stringify(st));
}

// ---------- read-only look at the API ----------
// Never print a field that could carry PII (Leap can add an email column per account).
const PII_KEY = /mail|phone|name|ssn|dob|birth|address|zip|ip/i;
async function probe(from: string, till: string, full: boolean) {
  const r = await apiLeads(from, till);
  const rows = (r.data ?? []).map((x) => Object.fromEntries(Object.entries(x).filter(([k, v]) => !PII_KEY.test(k) && !/@/.test(String(v ?? "")))));
  const count = (k: string) => {
    const m: Record<string, number> = {};
    for (const x of rows) { const v = String(x[k] ?? ""); m[v] = (m[v] ?? 0) + 1; }
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  };
  return {
    ok: true, from, till, pagination: r.pagination, meta: r.meta,
    keys: Object.keys((r.data ?? [])[0] ?? {}), sample: rows.slice(0, 5),
    subid1: count("subid1"), subaccount: count("subaccount"), status: count("status"),
    rows: full ? rows.map((x) => [x.lead_id, x.created_at, x.status, x.earnings, x.subid1, x.state]) : undefined,
  };
}

// ---------- handler ----------
Deno.serve(async (req: Request) => {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  try {
    if (!await hasCronKey(req)) return json({ error: "forbidden" }, 403);
  } catch (e) { return json({ ok: false, error: errText(e) }, 503); }
  const body = await req.json().catch(() => ({}));
  const day = (v: unknown, other: string) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : other;
  const { date: today } = localDate(new Date());

  if (body.apiProbe === true) {
    try { return json(await probe(day(body.from, today), day(body.till, today), body.full === true)); }
    catch (e) { return json({ ok: false, error: errText(e) }, 500); }
  }
  const alert = body.alert !== false;
  const from = day(body.from, shiftDate(today, -SYNC_DAYS_BACK)), till = day(body.till, today);
  if (from > till) return json({ ok: false, error: "from is after till" }, 400);

  try {
    const results = [];
    let unverified = 0;
    // The API allows 92 days per call; long backfills go a month at a time.
    for (let a = from; a <= till; a = shiftDate(a, 31)) {
      const end = shiftDate(a, 30);
      const { ids, ...r } = await syncRange(a, end < till ? end : till, alert);
      results.push(r);
      if (body.cron === true) unverified = await markUnverified(ids);   // the default range covers its 48h
    }
    await noteOk();
    // Twice an hour is plenty for a 6-hour signal, and keeps this off the per-minute path.
    if (alert && (body.quiet === true || (body.cron === true && new Date().getUTCMinutes() % 30 === 0))) {
      try { await siteQuietCheck(await quietCheck()); } catch (e) { console.error("watchdog:", errText(e)); }
    }
    return json({ ok: true, results, unverified });
  } catch (e) {
    const msg = errText(e, 500);
    await noteError(msg).catch((x) => console.error(errText(x)));
    return json({ ok: false, error: msg }, 500);
  }
});
