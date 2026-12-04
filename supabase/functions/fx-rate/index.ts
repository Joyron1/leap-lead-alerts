// fx-rate — Supabase Edge Function
// Stores the Bank of Israel representative USD→ILS rate ("שער יציג") in public.fx_rates, one row per
// rate date, for the dashboard's $ / ₪ switch. The Bank of Israel API refuses browser (CORS) calls,
// which is why the dashboard reads the rate from the table instead of fetching it itself.
//
//  {}            fetch the current representative rate and upsert it (cron, hourly on weekdays)
//  {"dry":true}  fetch and return it, write nothing
//
// Auth: x-cron-key header (value stored in app_secrets.cron_key). No secrets of its own.
// Failures are only returned; the dashboard keeps showing the last stored rate.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const BOI = "https://boi.org.il/PublicApi/GetExchangeRates?asJson=true";
const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

type BoiRate = { key?: string; currentExchangeRate?: number; unit?: number; lastUpdate?: string };

// Calendar day of a timestamp in Israel.
const israelDay = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

async function boiUsd(): Promise<{ day: string; usd_ils: number; published_at: string }> {
  const r = await fetch(BOI, { headers: { accept: "application/json", "user-agent": "snaploans-dashboard/1.0" }, signal: AbortSignal.timeout(20_000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`Bank of Israel HTTP ${r.status}`);
  let j: { exchangeRates?: BoiRate[] };
  try { j = JSON.parse(text); } catch { throw new Error("Bank of Israel: reply is not JSON"); }
  const usd = (j.exchangeRates ?? []).find((x) => x.key === "USD");
  const rate = Number(usd?.currentExchangeRate) / (Number(usd?.unit) || 1);
  if (!usd?.lastUpdate || !(rate > 1 && rate < 10)) throw new Error("Bank of Israel: no USD rate in the reply");
  return { day: israelDay(usd.lastUpdate), usd_ils: rate, published_at: new Date(usd.lastUpdate).toISOString() };
}

Deno.serve(async (req: Request) => {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const body = await req.json().catch(() => ({})) as { dry?: boolean };
  const { data: keyRow } = await supabase.from("app_secrets").select("value").eq("key", "cron_key").maybeSingle();
  if (!keyRow?.value || req.headers.get("x-cron-key") !== keyRow.value) return json({ error: "forbidden" }, 403);
  try {
    const row = await boiUsd();
    if (body.dry) return json({ ok: true, dry: true, ...row });
    const { error } = await supabase.from("fx_rates").upsert({ ...row, fetched_at: new Date().toISOString() }, { onConflict: "day" });
    if (error) throw new Error(`fx_rates: ${error.message}`);
    return json({ ok: true, ...row });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) }, 502);
  }
});
