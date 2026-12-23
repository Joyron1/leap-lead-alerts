// Shared by the edge functions: database client, internal settings, cron auth, Telegram, and the few
// formatting rules that must be identical everywhere.
import { createClient } from "npm:@supabase/supabase-js@2";

export const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
export const NETWORK = "snaploans.cash";
export const LEAP_TZ = "America/Los_Angeles";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const errText = (e: unknown, max = 300) => String((e as Error)?.message ?? e).slice(0, max);

export async function retry<T>(label: string, fn: () => Promise<T>, tries = 3, delayMs = 1500): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= tries; i++) {
    try { return await fn(); } catch (e) { last = e; if (i < tries) await sleep(delayMs * i); }
  }
  throw new Error(`${label}: ${errText(last)} (after ${tries} attempts)`);
}

// ---------- app_secrets ----------
// A failed read throws: treating it as "not set" would silently fall back to a default (a $3 alert
// threshold, a rejected cron call) with nothing to show for it.
export function getState(key: string): Promise<string> {
  return retry(`app_secrets ${key}`, async () => {
    const { data, error } = await supabase.from("app_secrets").select("value").eq("key", key).maybeSingle();
    if (error) throw new Error(error.message);
    return (data?.value as string | undefined) ?? "";
  }, 3, 400);
}
export async function setState(key: string, value: string) {
  const { error } = await supabase.from("app_secrets").upsert({ key, value }, { onConflict: "key" });
  if (error) throw new Error(`app_secrets ${key}: ${error.message}`);
}

// Cron and manual calls carry app_secrets.cron_key.
export async function hasCronKey(req: Request): Promise<boolean> {
  const sent = req.headers.get("x-cron-key");
  if (!sent) return false;
  const key = await getState("cron_key");
  return !!key && sent === key;
}

// Leads paying less than this are left to lead-digest instead of getting their own message. Dollars.
const DEFAULT_MIN_PAYOUT = 3;
export async function minPayout(): Promise<number> {
  const raw = await getState("alert_min_payout");
  const n = Number(raw);
  return raw !== "" && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MIN_PAYOUT;
}

// ---------- telegram ----------
// Telegram answers 429 / 502 / 504 now and then (9 lost alerts in the 90 days to 2026-12-24), so those are
// retried; anything else (bad token, bad text) is not going to fix itself.
export async function tg(text: string) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = Deno.env.get("TELEGRAM_CHAT_ID");
  if (!token || !chat) throw new Error("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set");
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15_000),
    });
    if (r.ok) return;
    const body = await r.text();
    if (attempt >= 3 || !(r.status === 429 || r.status >= 500)) throw new Error(`telegram ${r.status}: ${body.slice(0, 200)}`);
    const wait = Number(body.match(/"retry_after":\s*(\d+)/)?.[1]) || attempt * 2;
    await sleep(Math.min(wait, 10) * 1000);
  }
}

// ---------- formatting ----------
export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const shortSite = (d: string) => d.replace(/\.snaploans\.cash$/, "");

// 🔥 scale (owner's spec, 2026-09-18): one mark per full $10, nothing under $10, capped at 10 marks.
export const fireMarks = (payout: number) => "🔥".repeat(Math.max(0, Math.min(10, Math.floor(payout / 10))));

// "100;500" (the button the visitor clicked) -> "$100–$500"; falls back to the single amount.
export function formatLoan(range: string | null | undefined, amount?: number | string | null): string {
  const m = range?.match(/^(\d+(?:\.\d+)?);(\d+(?:\.\d+)?)$/);
  const usd = (v: unknown) => `$${Number(v).toLocaleString("en-US")}`;
  return m ? `${usd(m[1])}–${usd(m[2])}` : Number(amount) > 0 ? usd(amount) : "";
}

export function localDate(d: Date, tz = LEAP_TZ) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hour: Number(g("hour")) % 24 };
}
export function shiftDate(iso: string, days: number) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
