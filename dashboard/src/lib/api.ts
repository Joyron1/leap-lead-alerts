import { supabase } from "./supabase";
import { LEAD_STATUSES, normalizeLead, type Lead, type RawLead, type StatRow, type Withdrawal } from "./data";
import { applyTrades, attachFlows, type Account, type CashTx, type DailyValue, type Position, type Trade } from "./portfolio";
export type { DailyValue } from "./portfolio";

// PostgREST caps a response at 1000 rows, so page through. What comes back is decided by the
// RLS policies (signed-in, allow-listed, confirmed user) — nothing here widens access.
// `order` must be unique per row: with ties, a row can move between pages and be read twice or not at all.
async function fetchAll<T>(table: string, cols: string, order: string): Promise<T[]> {
  const out: T[] = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    const { data, error } = await supabase.from(table).select(cols).order(order, { ascending: true }).range(from, from + size - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    const rows = (data ?? []) as unknown as T[];
    out.push(...rows);
    if (rows.length < size) break;
  }
  return out;
}

const LEAD_COLS = "lead_id,domain,page,state,status,payout,pay_model,source,client_ts,received_at,loan_range,loan_amount,announced_at,cpa_at,paid_at";
export async function fetchLeads(): Promise<Lead[]> {
  const raw = await fetchAll<RawLead>("leap_leads", LEAD_COLS, "id");
  return raw.map(normalizeLead);
}
// Only the leads received since a moment: what the 2-minute refresh reads, instead of the whole table.
export async function fetchLeadsSince(ms: number): Promise<Lead[]> {
  const { data, error } = await supabase.from("leap_leads").select(LEAD_COLS).in("status", LEAD_STATUSES)
    .gte("received_at", new Date(ms).toISOString()).order("id", { ascending: false }).limit(1000);
  if (error) throw new Error(`leap_leads: ${error.message}`);
  if ((data ?? []).length === 1000) return fetchLeads();   // more than one page (a backfill just ran): read it all
  return ((data ?? []) as unknown as RawLead[]).map(normalizeLead);
}

// ---------- withdrawals (the one table the dashboard writes; RLS allows only dashboard users) ----------
type RawWithdrawal = { id: number; withdrawn_on: string; amount: number | string; note: string; created_by: string };
const toWithdrawal = (r: RawWithdrawal): Withdrawal =>
  ({ id: r.id, on: r.withdrawn_on, amount: Number(r.amount) || 0, note: r.note, createdBy: r.created_by });

export async function fetchWithdrawals(): Promise<Withdrawal[]> {
  const raw = await fetchAll<RawWithdrawal>("withdrawals", "id,withdrawn_on,amount,note,created_by", "id");
  return raw.map(toWithdrawal).sort((a, b) => b.on.localeCompare(a.on) || b.id - a.id);
}

export async function addWithdrawal(on: string, amount: number, note: string) {
  const { error } = await supabase.from("withdrawals").insert({ withdrawn_on: on, amount, note });
  if (error) throw new Error(error.message);
}

export async function deleteWithdrawal(id: number) {
  const { error, count } = await supabase.from("withdrawals").delete({ count: "exact" }).eq("id", id);
  if (error) throw new Error(error.message);
  if (!count) throw new Error("המשיכה לא נמחקה (אין הרשאה או שכבר נמחקה).");
}

export async function fetchStats(): Promise<StatRow[]> {
  const raw = await fetchAll<{ day: string; leads: number; accepted: number; earnings: number | string }>(
    "leap_daily_stats", "day,leads,accepted,earnings", "day");
  return raw.map((r) => ({ day: r.day, leads: r.leads, accepted: r.accepted, earnings: Number(r.earnings) || 0 }));
}

// ---------- IBKR portfolio (admins only: RLS returns zero rows to anyone else) ----------
const n = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const ts = (v: unknown): number | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);

// Holdings = the daily Flex statement plus today's trades applied on top (see applyTrades).
export async function fetchPortfolio(): Promise<{ positions: Position[]; account: Account | null; todayTrades: Trade[] }> {
  const [pos, acc, trd] = await Promise.all([
    supabase.from("ibkr_positions").select("conid,symbol,description,asset_class,currency,quantity,multiplier,cost_basis,close_price,fx_to_base,last_price,prev_close,quote_at"),
    supabase.from("ibkr_account").select("base_currency,cash,nav_reported,report_date,synced_at,sync_error,quote_error,summary_error").maybeSingle(),
    supabase.from("ibkr_trades").select("exec_id,conid,symbol,description,asset_class,currency,multiplier,quantity,price,net_cash,trade_date,trade_time"),
  ]);
  if (pos.error) throw new Error(`ibkr_positions: ${pos.error.message}`);
  if (acc.error) throw new Error(`ibkr_account: ${acc.error.message}`);
  if (trd.error) throw new Error(`ibkr_trades: ${trd.error.message}`);   // without them the holdings would silently be yesterday's
  const trades: Trade[] = ((trd.data ?? []) as Record<string, unknown>[]).map((r) => ({
    execId: String(r.exec_id), conid: String(r.conid), symbol: String(r.symbol), description: String(r.description ?? ""),
    assetClass: String(r.asset_class ?? ""), currency: String(r.currency ?? "USD"), multiplier: n(r.multiplier) ?? 1,
    quantity: n(r.quantity) ?? 0, price: n(r.price) ?? 0, netCash: n(r.net_cash), tradeDate: String(r.trade_date), tradeTime: (r.trade_time as string) ?? null,
  }));
  const positions = ((pos.data ?? []) as Record<string, unknown>[]).map((r) => ({
    conid: String(r.conid), symbol: String(r.symbol), description: String(r.description ?? ""), assetClass: String(r.asset_class ?? ""),
    currency: String(r.currency ?? "USD"), quantity: n(r.quantity) ?? 0, multiplier: n(r.multiplier) ?? 1,
    costBasis: n(r.cost_basis), closePrice: n(r.close_price), fxToBase: n(r.fx_to_base) ?? 1,
    lastPrice: n(r.last_price), prevClose: n(r.prev_close), quoteAt: ts(r.quote_at),
  }));
  const a = acc.data as Record<string, unknown> | null;
  const account = a && {
    base: String(a.base_currency ?? "USD"), cash: n(a.cash), navReported: n(a.nav_reported), reportDate: (a.report_date as string) ?? null,
    syncedAt: ts(a.synced_at), syncError: (a.sync_error as string) ?? null, quoteError: (a.quote_error as string) ?? null, summaryError: (a.summary_error as string) ?? null,
  };
  const merged = applyTrades(positions, account, trades);
  return { positions: merged.positions, account: merged.account, todayTrades: merged.applied };
}

// The portfolio's value at each IBKR day's close, with the S&P 500 close (admins only, via RLS).
export async function fetchDaily(): Promise<DailyValue[]> {
  const [rows, tx] = await Promise.all([
    fetchAll<Record<string, unknown>>("ibkr_daily", "day,nav,spx", "day"),
    fetchCashTx(),
  ]);
  return attachFlows(rows.map((r) => ({ day: String(r.day), nav: n(r.nav) ?? 0, spx: n(r.spx), flow: 0 })), tx);
}

export async function fetchCashTx(): Promise<CashTx[]> {
  const rows = await fetchAll<Record<string, unknown>>("ibkr_cash_tx", "tx_id,day,type,currency,amount,amount_base,symbol,description", "tx_id");
  return rows.sort((a, b) => String(a.day).localeCompare(String(b.day))).map((r) => ({
    id: String(r.tx_id), day: String(r.day), type: String(r.type), currency: String(r.currency),
    amount: n(r.amount) ?? 0, amountBase: n(r.amount_base) ?? 0, symbol: (r.symbol as string | null) ?? null, description: (r.description as string | null) ?? null,
  }));
}

export type StockChart = {
  points: { t: number; c: number }[];
  meta: { name: string; currency: string; price: number | null; prevClose: number | null; dayHigh: number | null; dayLow: number | null;
    high52: number | null; low52: number | null; volume: number | null };
};
// Price history for one held instrument, through the ibkr-sync function (admins only; it checks the caller's JWT).
export async function fetchStockChart(symbol: string, range: string): Promise<StockChart> {
  const { data, error } = await supabase.functions.invoke("ibkr-sync", { body: { chart: symbol, range } });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error(String(data?.error ?? "no data"));
  return { points: data.points ?? [], meta: data.meta };
}

export type StockInfo = {
  profile: { name: string; industry: string; exchange: string; country: string; ipo: string; marketCap: number | null } | null;
  metrics: { pe: number | null; eps: number | null; beta: number | null; dividendYield: number | null; revenueGrowth: number | null; netMargin: number | null } | null;
  analysts: { period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number } | null;
  earnings: { date: string; hour: string; epsEstimate: number | null; revenueEstimate?: number | null } | null;
  reports: Report[];
  news: { headline: string; source: string; url: string; at: number; image?: string | null }[];
};
// One past quarterly report: expected vs actual, and the share price's move on the first trading day after it.
export type Report = {
  year: number; quarter: number; period: string | null; date: string | null; hour: string;
  epsActual: number | null; epsEstimate: number | null; revenueActual: number | null; revenueEstimate: number | null; move: number | null;
};
// Company facts, analyst counts, next earnings date and news for one held stock (same admin-only function).
export async function fetchStockInfo(symbol: string): Promise<StockInfo> {
  const { data, error } = await supabase.functions.invoke("ibkr-sync", { body: { info: symbol } });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error(String(data?.error ?? "no data"));
  return { profile: data.profile ?? null, metrics: data.metrics ?? null, analysts: data.analysts ?? null, earnings: data.earnings ?? null, reports: data.reports ?? [], news: data.news ?? [] };
}

// A month of daily closes per held symbol, for the holding cards (same admin-only function).
export type Sparks = Record<string, { t: number; c: number }[]>;
export async function fetchSparks(): Promise<Sparks> {
  const { data, error } = await supabase.functions.invoke("ibkr-sync", { body: { sparks: true } });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error(String(data?.error ?? "no data"));
  return data.sparks ?? {};
}

export type StockSummary = { price: string; news: string; earnings: string; at: number | null };
// The daily written briefing for one held stock (written once a day by ibkr-sync; admins only through RLS).
export async function fetchStockSummary(symbol: string): Promise<StockSummary | null> {
  const { data, error } = await supabase.from("ibkr_summaries").select("price,news,earnings,generated_at").eq("symbol", symbol).maybeSingle();
  if (error) throw new Error(`ibkr_summaries: ${error.message}`);
  return data && { price: String(data.price), news: String(data.news), earnings: String(data.earnings), at: ts(data.generated_at) };
}

export type Market = {
  indices: { symbol: string; name: string; group?: string; price: number; prevClose: number | null; at: number | null; points: number[] }[];
  news: { headline: string; source: string; url: string; at: number; image?: string | null }[];
};
// The main US indices and general market headlines for the top of the portfolio page (same admin-only function).
export async function fetchMarket(): Promise<Market> {
  const { data, error } = await supabase.functions.invoke("ibkr-sync", { body: { market: true } });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error(String(data?.error ?? "no data"));
  return { indices: data.indices ?? [], news: data.news ?? [] };
}
