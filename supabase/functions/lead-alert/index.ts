// lead-alert — Supabase Edge Function
// Receives a minimal, PII-free ping from the snaploans.cash sites whenever the Leap Theory embedded form
// finishes posting a lead, stores it, and sends the Telegram alert.
//
// The endpoint is public by nature (a visitor's browser calls it) and an Origin header can be faked, so
// nothing is announced on the caller's word: the lead is looked up in Leap first. Not there yet = stored
// silently, and leap-sync announces it within a minute; never there = leap-sync marks it 'unverified'.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { errText, esc, fireMarks, formatLoan, localDate, minPayout, NETWORK, supabase, tg } from "../_shared/common.ts";
import { apiLeads, toLead, type Lead } from "../_shared/leap.ts";

// The site the ping came from, or null for anyone else.
function siteOf(origin: string | null): string | null {
  try {
    const h = new URL(origin ?? "").hostname.toLowerCase();
    return h === NETWORK || h.endsWith("." + NETWORK) ? h : null;
  } catch { return null; }
}

// The lead as Leap has it, null when Leap does not list it (yet). Newest leads come first.
async function lookup(id: string): Promise<Lead | null> {
  const { date } = localDate(new Date());
  const r = await apiLeads(date, date, 1, 100);
  const row = (r.data ?? []).find((x) => String(x.lead_id) === id);
  return row ? toLead(row) : null;
}

const REPORTED = new Set(["accepted", "rejected", "cpa"]);

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const site = siteOf(origin);
  const headers = {
    "Access-Control-Allow-Origin": site ? origin! : "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Vary": "Origin",
    "content-type": "application/json",
  };
  const reply = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply({ error: "method not allowed" }, 405);
  if (!site) return reply({ error: "forbidden origin" }, 403);

  const raw = await req.text();
  if (raw.length > 4000) return reply({ error: "too large" }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reply({ error: "bad json" }, 400); }
  if (!body || typeof body !== "object") return reply({ error: "bad json" }, 400);

  const leadId = String(body.leadId ?? "").trim();
  if (!/^\d{6,20}$/.test(leadId)) return reply({ error: "bad leadId" }, 400);

  const said = String(body.status ?? "").toLowerCase();
  const num = (v: unknown, max: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= max ? Math.round(n * 100) / 100 : 0; };
  const row = {
    lead_id: leadId,
    domain: site,
    page: String(body.page ?? "").split(/[?#]/)[0].slice(0, 200),   // path only: a query string could carry anything
    state: /^[a-z]{2}$/i.test(String(body.state ?? "")) ? String(body.state).toUpperCase() : "",
    status: "pending", payout: 0,     // what the browser says is not stored as fact; Leap's answer below is
    pay_model: String(body.payModel ?? "").replace(/[^\w-]/g, "").slice(0, 10),
    is_declined: body.isDeclined === true,
    source: ["xhr", "fetch", "hook"].includes(String(body.source)) ? String(body.source) : "xhr",
    loan_amount: num(body.loanAmount, 100000) || null,
    loan_range: String(body.loanRange ?? "").match(/^\d{1,6}(?:\.\d+)?;\d{1,6}(?:\.\d+)?$/)?.[0] ?? null,
    // The visitor's clock can be days off (seen: 17 days, 2026-11). Trust it only within 10 minutes of ours;
    // otherwise leave it empty so received_at is used until leap-sync writes Leap's own time.
    client_ts: (() => {
      const t = Date.parse(String(body.ts ?? ""));
      return Math.abs(t - Date.now()) <= 10 * 60e3 ? new Date(t).toISOString() : null;
    })(),
  };

  // Insert first; a second ping for the same lead (e.g. the backup hook) is ignored.
  const { data: inserted, error } = await supabase
    .from("leap_leads").upsert(row, { onConflict: "lead_id", ignoreDuplicates: true }).select("id");
  if (error) { console.error("insert:", error.message); return reply({ error: "not stored" }, 500); }
  if (!inserted?.length) {
    // Known already: only fill in what the browser alone knows, and only where it is still missing.
    for (const k of ["loan_amount", "loan_range", "pay_model", "page"] as const) {
      if (!row[k]) continue;
      const empty = k === "pay_model" || k === "page" ? `${k}.is.null,${k}.eq.""` : `${k}.is.null`;
      await supabase.from("leap_leads").update({ [k]: row[k] }).eq("lead_id", leadId).or(empty);
    }
  }

  // Leap's word on the lead. When its API is down the browser's report is all there is, so use that.
  let status = REPORTED.has(said) ? said : "pending", payout = num(body.payout, 1000);
  try {
    const l = await lookup(leadId);
    if (!l) return reply({ ok: true, held: "not in Leap yet" });
    status = l.status; payout = l.earnings;
  } catch (e) { console.error("lookup:", errText(e)); }

  // $0 and CPA leads are announced by leap-sync, once Leap has settled them (the payout often comes a
  // minute after the status), with their own look so they never read like a paid lead.
  const accepted = status === "accepted" && payout > 0;
  if (!accepted && status !== "rejected") return reply({ ok: true, held: "not settled" });
  if (payout < await minPayout()) return reply({ ok: true, held: "digest" });

  // Claim the announcement: whoever sets announced_at first (this function or leap-sync) sends it. The
  // "sending" marker lets leap-sync pick it up if this run dies or Telegram refuses the message.
  const { data: claimed } = await supabase.from("leap_leads")
    .update({ status, payout, announced_at: new Date().toISOString(), telegram_error: `new sending ${new Date().toISOString()}` })
    .eq("lead_id", leadId).is("announced_at", null).is("digested_at", null).eq("telegram_sent", false)
    .select("domain, state, loan_range, loan_amount, pay_model");
  if (!claimed?.length) return reply({ ok: true, duplicate: true });
  const s = claimed[0] as { domain: string; state: string; loan_range: string | null; loan_amount: number | null; pay_model: string };

  // Leap's isDeclined flag only means the visitor was not redirected to a lender; the lead is still
  // accepted and paid, so it is shown as ACCEPTED. The money is in the headline so it shows in the preview.
  const loan = formatLoan(s.loan_range, s.loan_amount);
  const text = [
    `${accepted ? "✅" : "❌"} <b>ליד חדש – ${accepted ? `ACCEPTED – $${payout.toFixed(2)}` : "REJECTED"}</b> ${fireMarks(payout)}`.trim(),
    `🌐 ${esc(s.domain)}`,
    `📍 ${esc(s.state || "?")}`,
    `💵 $${payout.toFixed(2)}${s.pay_model ? ` (${esc(s.pay_model)})` : ""}`,
    ...(loan ? [`🏦 סכום מבוקש: ${esc(loan)}`] : []),
    `🆔 ${esc(leadId)}`,
  ].join("\n");

  let failed: string | null = null;
  try { await tg(text); } catch (e) { failed = `new failed ${errText(e)}`; }
  await supabase.from("leap_leads").update({ telegram_sent: !failed, telegram_error: failed }).eq("lead_id", leadId);
  return reply({ ok: !failed });
});
