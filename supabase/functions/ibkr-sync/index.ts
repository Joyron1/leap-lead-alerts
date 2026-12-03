// ibkr-sync — Supabase Edge Function
// Read-only mirror of the owners' Interactive Brokers portfolio for the dashboard's "תיק" page.
//
//  {"flex":true}    once a day: pull holdings (quantity, cost, closing price, cash) from the IBKR Flex Web
//                   Service. Flex is an end-of-day report, so a trade shows up the next morning.
//  {"quotes":true}  every 2 minutes during US market hours: refresh the price of each US stock/ETF from a
//                   public quote source, so the value in the dashboard moves during the day.
//  {"chart":"NVDA","range":"1y"}  from the dashboard, with a signed-in ADMIN's JWT instead of the cron key:
//                   price history of one held instrument for its page (only symbols that are in the portfolio).
//  {"info":"NVDA"}  same caller rule as chart: company facts, analyst counts, next earnings date and news (Finnhub).
//  {"flex":true,"dry":true} / {"debug":true,"symbols":["AAPL"]}   look without writing anything.
//
// Nothing here can trade: the Flex token only reads reports. No account number, name or any other
// personal detail is stored; only instrument, quantity, cost and prices.
// Auth: x-cron-key header (value stored in app_secrets.cron_key).
// Secrets: IBKR_FLEX_TOKEN, IBKR_FLEX_QUERY_ID; optional FINNHUB_API_KEY (preferred quote source when set).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { parseFlexReply, parseFlexStatement, quoteSymbol, type FlexStatement } from "../_shared/flex.ts";

const FLEX_TOKEN = Deno.env.get("IBKR_FLEX_TOKEN") ?? "";
const FLEX_QUERY = Deno.env.get("IBKR_FLEX_QUERY_ID") ?? "";
const FINNHUB_KEY = Deno.env.get("FINNHUB_API_KEY") ?? "";
const FLEX_SEND = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest";
const FLEX_GET = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement";
const UA = "snaploans-dashboard/1.0";
const FLEX_NOT_READY = new Set(["1009", "1018", "1019", "1021"]);   // busy / rate limited / still generating / try again

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ORIGINS = ["https://leap-lead-alerts.vercel.app", "http://localhost:5180"];
const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && ORIGINS.includes(origin) ? origin : ORIGINS[0],
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
});
const CHART_RANGES: Record<string, string> = { "1d": "5m", "5d": "30m", "1mo": "1d", "6mo": "1d", "1y": "1d", "5y": "1wk" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getText(url: string, headers: Record<string, string> = {}): Promise<string> {
  const r = await fetch(url, { headers: { "user-agent": UA, ...headers }, signal: AbortSignal.timeout(20_000) });
  const body = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${body.slice(0, 120)}`);   // never include the URL: it carries the token
  return body;
}

// ---------- Flex: holdings ----------
async function fetchFlex(): Promise<FlexStatement> {
  if (!FLEX_TOKEN || !FLEX_QUERY) throw new Error("IBKR_FLEX_TOKEN / IBKR_FLEX_QUERY_ID not set");
  const sent = parseFlexReply(await getText(`${FLEX_SEND}?t=${encodeURIComponent(FLEX_TOKEN)}&q=${encodeURIComponent(FLEX_QUERY)}&v=3`));
  if (!sent) throw new Error("IBKR: unexpected reply to SendRequest");
  if (!sent.ok || !sent.reference) throw new Error(`IBKR ${sent.code}: ${sent.message || "request refused"}`);

  const base = sent.url.startsWith("https://") && new URL(sent.url).hostname.endsWith(".interactivebrokers.com") ? sent.url : FLEX_GET;
  for (let attempt = 0; attempt < 8; attempt++) {
    await sleep(attempt ? 5000 : 2000);
    const xml = await getText(`${base}?t=${encodeURIComponent(FLEX_TOKEN)}&q=${encodeURIComponent(sent.reference)}&v=3`);
    const reply = parseFlexReply(xml);
    if (!reply) {
      if (!/<FlexQueryResponse[\s>]/.test(xml)) throw new Error("IBKR: the statement is not XML. Set the Flex query's format to XML.");
      return parseFlexStatement(xml);
    }
    if (!FLEX_NOT_READY.has(reply.code)) throw new Error(`IBKR ${reply.code}: ${reply.message || "statement failed"}`);
  }
  throw new Error("IBKR: the statement was not ready after 40 seconds");
}

async function saveFlex(s: FlexStatement) {
  if (!s.hasPositionsSection) throw new Error('The Flex query has no "Open Positions" section, so holdings cannot be read.');
  const now = new Date().toISOString();
  // Upsert only the Flex columns, so the latest quote on a row survives the daily refresh.
  const rows = s.positions.map((p) => ({ ...p, updated_at: now }));
  if (rows.length) {
    const { error } = await supabase.from("ibkr_positions").upsert(rows, { onConflict: "conid" });
    if (error) throw new Error(`upsert positions: ${error.message}`);
  }
  // Whatever IBKR no longer lists was sold.
  const { error: delError } = await supabase.from("ibkr_positions").delete().lt("updated_at", now);
  if (delError) throw new Error(`delete sold positions: ${delError.message}`);
  const { error } = await supabase.from("ibkr_account").upsert({
    id: 1, cash: s.cash, nav_reported: s.nav, report_date: s.report_date, synced_at: now, sync_error: null,
    ...(s.base_currency ? { base_currency: s.base_currency } : {}),
  });
  if (error) throw new Error(`upsert account: ${error.message}`);
}

// ---------- quotes ----------
type Quote = { price: number; prev: number | null; at: string };

async function yahoo(sym: string): Promise<Quote | null> {
  const j = JSON.parse(await getText(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=1d`,
    { "user-agent": "Mozilla/5.0" }));
  const m = j?.chart?.result?.[0]?.meta;
  const price = Number(m?.regularMarketPrice);
  if (!(price > 0)) return null;
  const prev = Number(m?.chartPreviousClose ?? m?.previousClose);
  return { price, prev: prev > 0 ? prev : null, at: new Date((Number(m?.regularMarketTime) || Date.now() / 1000) * 1000).toISOString() };
}

async function finnhub(sym: string): Promise<Quote | null> {
  const j = JSON.parse(await getText(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym.replace("-", "."))}`, { "x-finnhub-token": FINNHUB_KEY }));
  const price = Number(j?.c);
  if (!(price > 0)) return null;
  return { price, prev: Number(j?.pc) > 0 ? Number(j.pc) : null, at: new Date((Number(j?.t) || Date.now() / 1000) * 1000).toISOString() };
}

async function quote(sym: string): Promise<Quote | null> {
  if (FINNHUB_KEY) { try { const q = await finnhub(sym); if (q) return q; } catch { /* fall through to the keyless source */ } }
  return await yahoo(sym);
}

async function quotesFor(symbols: string[]) {
  const out = new Map<string, Quote>();
  const errors: string[] = [];
  const queue = [...new Set(symbols)];
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
    for (let s = queue.pop(); s; s = queue.pop()) {
      try { const q = await quote(s); if (q) out.set(s, q); else errors.push(`${s}: no price`); }
      catch (e) { errors.push(`${s}: ${String((e as Error)?.message ?? e).slice(0, 80)}`); }
    }
  }));
  return { out, errors };
}

async function refreshQuotes() {
  const { data, error } = await supabase.from("ibkr_positions").select("conid, symbol, asset_class, currency");
  if (error) throw new Error(`select positions: ${error.message}`);
  const rows = (data ?? []) as { conid: string; symbol: string; asset_class: string; currency: string }[];
  const wanted = rows.map((r) => ({ conid: r.conid, sym: quoteSymbol(r) })).filter((r): r is { conid: string; sym: string } => !!r.sym);
  const { out, errors } = await quotesFor(wanted.map((w) => w.sym));
  let updated = 0;
  for (const w of wanted) {
    const q = out.get(w.sym);
    if (!q) continue;
    const { error: upError } = await supabase.from("ibkr_positions")
      .update({ last_price: q.price, prev_close: q.prev, quote_at: q.at }).eq("conid", w.conid);
    if (upError) errors.push(`${w.sym}: ${upError.message}`); else updated++;
  }
  // All quotes failing is worth showing in the dashboard; a single odd ticker is not.
  if (wanted.length) {
    await supabase.from("ibkr_account").update({ quote_error: updated ? null : (errors[0] ?? "no quotes") }).eq("id", 1);
  }
  return { positions: rows.length, quoted: wanted.length, updated, errors: errors.slice(0, 5) };
}

// Price history of one held instrument. Only symbols that are in ibkr_positions are served, so this
// can never become a general-purpose proxy to the quote source.
async function chartFor(symbol: string, range: string) {
  const interval = CHART_RANGES[range];
  if (!interval) throw new Error("unknown range");
  const { data, error } = await supabase.from("ibkr_positions").select("symbol, asset_class, currency");
  if (error) throw new Error(`select positions: ${error.message}`);
  const held = ((data ?? []) as { symbol: string; asset_class: string; currency: string }[]).find((p) => p.symbol === symbol);
  const sym = held && quoteSymbol(held);
  if (!sym) throw new Error("no public price history for this instrument");
  const j = JSON.parse(await getText(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=${interval}&range=${range}`,
    { "user-agent": "Mozilla/5.0" }));
  const res = j?.chart?.result?.[0];
  const m = res?.meta ?? {};
  const ts: number[] = res?.timestamp ?? [];
  const closes: (number | null)[] = res?.indicators?.quote?.[0]?.close ?? [];
  const points = ts.map((t, i) => ({ t: t * 1000, c: closes[i] })).filter((p): p is { t: number; c: number } => typeof p.c === "number" && p.c > 0)
    .map((p) => ({ t: p.t, c: Math.round(p.c * 10000) / 10000 }));
  const n = (v: unknown) => (Number(v) > 0 ? Number(v) : null);
  return {
    symbol, range, points,
    meta: {
      name: String(m.longName ?? m.shortName ?? ""), currency: String(m.currency ?? "USD"), price: n(m.regularMarketPrice),
      prevClose: n(m.chartPreviousClose ?? m.previousClose), dayHigh: n(m.regularMarketDayHigh), dayLow: n(m.regularMarketDayLow),
      high52: n(m.fiftyTwoWeekHigh), low52: n(m.fiftyTwoWeekLow), volume: n(m.regularMarketVolume),
    },
  };
}

// Company facts, analyst counts, next earnings date and recent news for one held US stock (Finnhub).
// Each part is optional: whatever fails is simply missing from the answer.
async function infoFor(symbol: string) {
  if (!FINNHUB_KEY) throw new Error("FINNHUB_API_KEY not set");
  const { data, error } = await supabase.from("ibkr_positions").select("symbol, asset_class, currency");
  if (error) throw new Error(`select positions: ${error.message}`);
  const held = ((data ?? []) as { symbol: string; asset_class: string; currency: string }[]).find((p) => p.symbol === symbol);
  const sym = held && quoteSymbol(held);
  if (!sym) throw new Error("no company data for this instrument");
  const fh = sym.replace("-", ".");
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const now = Date.now();
  // deno-lint-ignore no-explicit-any
  const get = async (path: string): Promise<any> => {
    try { return JSON.parse(await getText(`https://finnhub.io/api/v1/${path}`, { "x-finnhub-token": FINNHUB_KEY })); } catch { return null; }
  };
  const [profile, metric, recs, news, cal] = await Promise.all([
    get(`stock/profile2?symbol=${encodeURIComponent(fh)}`),
    get(`stock/metric?symbol=${encodeURIComponent(fh)}&metric=all`),
    get(`stock/recommendation?symbol=${encodeURIComponent(fh)}`),
    get(`company-news?symbol=${encodeURIComponent(fh)}&from=${day(now - 10 * 86400e3)}&to=${day(now)}`),
    get(`calendar/earnings?symbol=${encodeURIComponent(fh)}&from=${day(now)}&to=${day(now + 120 * 86400e3)}`),
  ]);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const s = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
  const m = metric?.metric ?? {};
  const word = s(profile?.name).split(/[\s,.]+/)[0].toLowerCase();
  const about = (h: unknown) => { const t = String(h ?? "").toLowerCase(); return (word.length > 2 && t.includes(word)) || new RegExp(`\\b${fh.toLowerCase().replace(".", "\\.")}\\b`).test(t); };
  const rec = Array.isArray(recs) && recs.length ? [...recs].sort((a, b) => String(b.period).localeCompare(String(a.period)))[0] : null;
  const next = Array.isArray(cal?.earningsCalendar)
    ? [...cal.earningsCalendar].filter((e) => typeof e?.date === "string").sort((a, b) => a.date.localeCompare(b.date))[0] : null;
  return {
    symbol,
    profile: profile?.name ? {
      name: s(profile.name), industry: s(profile.finnhubIndustry), exchange: s(profile.exchange), country: s(profile.country, 8),
      ipo: s(profile.ipo, 10), marketCap: n(profile.marketCapitalization) === null ? null : profile.marketCapitalization * 1e6,
    } : null,
    metrics: metric?.metric ? {
      pe: n(m.peTTM) ?? n(m.peBasicExclExtraTTM), eps: n(m.epsTTM) ?? n(m.epsBasicExclExtraItemsTTM), beta: n(m.beta),
      dividendYield: n(m.dividendYieldIndicatedAnnual), revenueGrowth: n(m.revenueGrowthTTMYoy), netMargin: n(m.netProfitMarginTTM),
    } : null,
    analysts: rec ? { period: s(rec.period, 10), strongBuy: n(rec.strongBuy) ?? 0, buy: n(rec.buy) ?? 0, hold: n(rec.hold) ?? 0, sell: n(rec.sell) ?? 0, strongSell: n(rec.strongSell) ?? 0 } : null,
    earnings: next ? { date: s(next.date, 10), hour: s(next.hour, 4), epsEstimate: n(next.epsEstimate) } : null,
    // Finnhub tags loosely related stories too: those that name the company or ticker come first.
    news: Array.isArray(news) ? news.filter((x) => typeof x?.url === "string" && x.url.startsWith("https://") && x.headline)
      .sort((a, b) => Number(about(b.headline)) - Number(about(a.headline)) || (b.datetime ?? 0) - (a.datetime ?? 0)).slice(0, 6)
      .map((x) => ({ headline: s(x.headline, 220), source: s(x.source, 40), url: s(x.url, 500), at: (Number(x.datetime) || 0) * 1000 })) : [],
  };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const json = (o: unknown, status = 200) =>
    new Response(JSON.stringify(o), { status, headers: { ...cors(origin), "content-type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const body = await req.json().catch(() => ({})) as { flex?: boolean; quotes?: boolean; dry?: boolean; debug?: boolean; symbols?: string[]; chart?: string; range?: string; info?: string };
  const { data: keyRow } = await supabase.from("app_secrets").select("value").eq("key", "cron_key").maybeSingle();
  const key = keyRow?.value ?? "";
  const isSystem = !!key && req.headers.get("x-cron-key") === key;

  if (!isSystem) {
    // The dashboard: a signed-in, confirmed ADMIN may read a chart. Nothing else is reachable this way.
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data } = token ? await supabase.auth.getUser(token) : { data: { user: null } };
    const user = data.user;
    if (!user?.email || !user.email_confirmed_at) return json({ error: "forbidden" }, 403);
    const { data: row } = await supabase.from("dashboard_users").select("role").eq("email", user.email.toLowerCase()).maybeSingle();
    if (row?.role !== "admin" || (typeof body.chart !== "string" && typeof body.info !== "string")) return json({ error: "forbidden" }, 403);
  }
  if (typeof body.info === "string") {
    try { return json({ ok: true, ...(await infoFor(body.info)) }); }
    catch (e) { return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) }, 502); }
  }
  if (typeof body.chart === "string") {
    try { return json({ ok: true, ...(await chartFor(body.chart, String(body.range ?? "1y"))) }); }
    catch (e) { return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) }, 502); }
  }

  try {
    if (body.debug) {
      const { out, errors } = await quotesFor((body.symbols ?? ["AAPL"]).slice(0, 10).map((s) => String(s).toUpperCase()));
      return json({ ok: true, source: FINNHUB_KEY ? "finnhub, then yahoo" : "yahoo", quotes: Object.fromEntries(out), errors });
    }
    if (body.flex) {
      try {
        const s = await fetchFlex();
        if (body.dry) return json({ ok: true, dry: true, ...s });
        await saveFlex(s);
        const q = await refreshQuotes();
        return json({ ok: true, positions: s.positions.length, cash: s.cash, nav: s.nav, report_date: s.report_date, quotes: q });
      } catch (e) {
        const message = String((e as Error)?.message ?? e).slice(0, 300);
        // Keep the last good holdings on screen and say why they are stale.
        if (!body.dry) await supabase.from("ibkr_account").upsert({ id: 1, sync_error: message, sync_error_at: new Date().toISOString() });
        return json({ ok: false, error: message }, 500);
      }
    }
    return json({ ok: true, ...(await refreshQuotes()) });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, 500);
  }
});
