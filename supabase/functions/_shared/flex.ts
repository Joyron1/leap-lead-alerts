// Pure parsing of IBKR Flex Web Service XML (no Deno APIs), so the dashboard's selftest can cover it.
// A Flex statement is attribute-only XML: <OpenPosition symbol="AAPL" position="10" ... />.

export type FlexPosition = {
  conid: string; symbol: string; description: string; asset_class: string; currency: string;
  quantity: number; multiplier: number; cost_basis: number | null; close_price: number | null;
  fx_to_base: number; report_date: string | null;
};
export type FlexStatement = {
  hasPositionsSection: boolean;      // false = the Flex query lacks "Open Positions": never treat that as "sold everything"
  positions: FlexPosition[];
  cash: number | null;               // base currency, from the Net Asset Value section when present
  nav: number | null;                // IBKR's own total for report_date, base currency
  report_date: string | null;        // YYYY-MM-DD
  base_currency: string | null;      // from the Account Information section, or inferred when everything is plain USD
};
export type FlexReply = { ok: boolean; reference: string; url: string; code: string; message: string };

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = unescape(m[2]);
  return out;
}
const elements = (xml: string, name: string) =>
  [...xml.matchAll(new RegExp(`<${name}(?=[\\s/>])([^>]*)>`, "g"))].map((m) => attrs(m[1]));
const text = (xml: string, name: string) => unescape(xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim() ?? "");

const num = (v: string | undefined): number | null => {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
// Flex dates come as 20261202 (default) or 2026-12-02, sometimes with a ";time" suffix.
export const flexDate = (v: string | undefined): string | null => {
  const d = (v ?? "").split(/[;, ]/)[0].replace(/[-/]/g, "");
  return /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null;
};

// The reply to SendRequest, and to GetStatement while the statement is not ready (or on an error).
export function parseFlexReply(xml: string): FlexReply | null {
  if (!/<FlexStatementResponse[\s>]/.test(xml)) return null;
  return {
    ok: text(xml, "Status") === "Success",
    reference: text(xml, "ReferenceCode"), url: text(xml, "Url"),
    code: text(xml, "ErrorCode"), message: text(xml, "ErrorMessage"),
  };
}

export function parseFlexStatement(xml: string): FlexStatement {
  const byConid = new Map<string, FlexPosition>();
  for (const a of elements(xml, "OpenPosition")) {
    // With "lot" detail switched on, each position repeats per tax lot; the SUMMARY row already holds the total.
    if (a.levelOfDetail && a.levelOfDetail !== "SUMMARY") continue;
    const quantity = num(a.position);
    const conid = a.conid || `${a.assetCategory}:${a.symbol}:${a.currency}`;
    if (!a.symbol || quantity === null || quantity === 0) continue;
    const p: FlexPosition = {
      conid, symbol: a.symbol, description: a.description ?? "", asset_class: a.assetCategory ?? "",
      currency: a.currency || "USD", quantity, multiplier: num(a.multiplier) || 1,
      cost_basis: num(a.costBasisMoney), close_price: num(a.markPrice),
      fx_to_base: num(a.fxRateToBase) || 1, report_date: flexDate(a.reportDate),
    };
    // A query covering several accounts lists the same instrument once per account: add them up.
    const prev = byConid.get(conid);
    if (prev) {
      prev.quantity += p.quantity;
      prev.cost_basis = prev.cost_basis === null && p.cost_basis === null ? null : (prev.cost_basis ?? 0) + (p.cost_basis ?? 0);
    } else byConid.set(conid, p);
  }

  // Net Asset Value section: one row per day, the last one is the statement's closing figure.
  const eqRows = elements(xml, "EquitySummaryByReportDateInBase").filter((a) => flexDate(a.reportDate));
  eqRows.sort((a, b) => flexDate(a.reportDate)!.localeCompare(flexDate(b.reportDate)!));
  const lastDay = eqRows.length ? flexDate(eqRows[eqRows.length - 1].reportDate) : null;
  const dayRows = eqRows.filter((a) => flexDate(a.reportDate) === lastDay);   // one per account
  const sum = (k: string) => dayRows.some((a) => num(a[k]) !== null) ? dayRows.reduce((s, a) => s + (num(a[k]) ?? 0), 0) : null;

  const positions = [...byConid.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
  const stmt = elements(xml, "FlexStatement")[0];
  const allUsd = positions.length > 0 && positions.every((p) => p.currency === "USD" && p.fx_to_base === 1);
  return {
    hasPositionsSection: /<OpenPositions[\s/>]/.test(xml),
    positions, cash: sum("cash"), nav: sum("total"),
    report_date: lastDay ?? positions.find((p) => p.report_date)?.report_date ?? flexDate(stmt?.toDate),
    base_currency: elements(xml, "AccountInformation")[0]?.currency || (allUsd ? "USD" : null),
  };
}

// Net Asset Value section as a daily series (one row per day, accounts added up): the portfolio's total
// value and cash at each day's close, base currency. Used for the value-over-time chart.
export function parseNavHistory(xml: string): { day: string; nav: number; cash: number | null }[] {
  const by = new Map<string, { nav: number; cash: number | null }>();
  for (const a of elements(xml, "EquitySummaryByReportDateInBase")) {
    const day = flexDate(a.reportDate), total = num(a.total);
    if (!day || total === null) continue;
    const x = by.get(day) ?? { nav: 0, cash: null };
    x.nav += total;
    const c = num(a.cash);
    if (c !== null) x.cash = (x.cash ?? 0) + c;
    by.set(day, x);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v }));
}

// Cash Transactions section: deposits/withdrawals (needed to tell a return from money put in), dividends,
// withholding tax, interest, fees. amount is signed in the row's currency (+ in, - out); amount_base is the
// same in the account's base currency. A deposit's description can name the bank, so it is not kept.
export type FlexCashTx = {
  tx_id: string; day: string; type: string; currency: string; amount: number; amount_base: number;
  symbol: string | null; description: string | null;
};
export const isDeposit = (type: string) => /deposit|withdraw/i.test(type);
export function parseCashTransactions(xml: string): FlexCashTx[] {
  const out = new Map<string, FlexCashTx>();
  for (const a of elements(xml, "CashTransaction")) {
    if (a.levelOfDetail && a.levelOfDetail.toUpperCase() === "SUMMARY") continue;
    const amount = num(a.amount), day = flexDate(a.reportDate) ?? flexDate(a.dateTime) ?? flexDate(a.settleDate);
    const type = a.type ?? "";
    if (amount === null || amount === 0 || !day || !type) continue;
    const id = a.transactionID || `${day}:${type}:${a.currency}:${amount}:${a.symbol ?? ""}`;
    out.set(id, {
      tx_id: id, day, type, currency: a.currency || "USD", amount,
      amount_base: Math.round(amount * (num(a.fxRateToBase) || 1) * 100) / 100,
      symbol: a.symbol || null, description: isDeposit(type) ? null : (a.description || null),
    });
  }
  return [...out.values()];
}

// Trade Confirmation statement (the "dashboard-trades" query, period Today): one row per execution.
// quantity is signed (+ bought, - sold); net_cash is in the trade's currency (- paid, + received).
export type FlexTrade = {
  exec_id: string; conid: string; symbol: string; description: string; asset_class: string; currency: string;
  multiplier: number; quantity: number; price: number; net_cash: number | null; trade_date: string; trade_time: string | null;   // trade_time: IBKR's clock (US Eastern), HH:MM:SS
};
export function parseTradeConfirms(xml: string): FlexTrade[] {
  const out = new Map<string, FlexTrade>();
  for (const a of elements(xml, "TradeConfirm")) {
    const side = (a.buySell ?? "").toUpperCase();
    if (side.includes("CA.")) continue;                       // a cancellation, never a trade of its own
    const qty = num(a.quantity), price = num(a.price), tradeDate = flexDate(a.tradeDate ?? a.dateTime);
    if (!a.symbol || !qty || price === null || !tradeDate || !(side.startsWith("BUY") || side.startsWith("SELL"))) continue;
    const id = a.execID || a.tradeID;
    if (!id) continue;
    const t = (a.dateTime ?? "").split(/[;, ]/)[1] ?? "";
    out.set(id, {
      exec_id: id, conid: a.conid || `${a.assetCategory}:${a.symbol}:${a.currency}`, symbol: a.symbol,
      description: a.description ?? "", asset_class: a.assetCategory ?? "", currency: a.currency || "USD",
      multiplier: num(a.multiplier) || 1, quantity: Math.abs(qty) * (side.startsWith("SELL") ? -1 : 1), price,
      net_cash: num(a.netCash), trade_date: tradeDate,
      trade_time: /^\d{6}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}` : null,
    });
  }
  return [...out.values()];
}

// The ticker a public quote source knows, or null when only IBKR's own closing price can be used
// (options, bonds, funds, non-US listings).
export function quoteSymbol(p: { asset_class: string; currency: string; symbol: string }): string | null {
  if (p.asset_class !== "STK" || p.currency !== "USD") return null;
  const s = p.symbol.trim().toUpperCase();
  return /^[A-Z]{1,5}([ .][A-Z]{1,2})?$/.test(s) ? s.replace(/[ .]/, "-") : null;   // "BRK B" → "BRK-B"
}
