// Pure maths for the IBKR portfolio page (covered by selftest.ts). Amounts are in the account's base currency.

export type Position = {
  conid: string; symbol: string; description: string; assetClass: string; currency: string;
  quantity: number; multiplier: number; costBasis: number | null; closePrice: number | null; fxToBase: number;
  lastPrice: number | null; prevClose: number | null; quoteAt: number | null;
};
export type Account = {
  base: string; cash: number | null; navReported: number | null; reportDate: string | null;
  syncedAt: number | null; syncError: string | null; quoteError: string | null; summaryError?: string | null;
};
export type Holding = Position & {
  price: number;               // latest quote, or IBKR's closing price when there is no quote
  quoted: boolean;
  value: number;
  dayChange: number | null;    // null when no quote: unknown, not zero
  dayPct: number | null;
  pnl: number | null;          // unrealized, against cost
  pnlPct: number | null;
  weight: number;              // share of the invested value
};
export type Portfolio = {
  holdings: Holding[];
  invested: number; cash: number; total: number;
  dayChange: number | null; dayPct: number | null;
  pnl: number | null; pnlPct: number | null;
  quoteAt: number | null;      // newest quote time
  unquoted: number;            // holdings valued at the last close only
};

export type Trade = {
  execId: string; conid: string; symbol: string; description: string; assetClass: string; currency: string;
  multiplier: number; quantity: number; price: number; netCash: number | null; tradeDate: string; tradeTime: string | null;
};

// The daily Flex statement is as of account.reportDate. Trades dated after it (today's, from the Trade
// Confirmation query) are applied on top: quantities move, cost follows average cost, cash takes the trade's
// net cash, and a position sold out disappears. Once the next statement covers that day, nothing is applied.
export function applyTrades(positions: Position[], account: Account | null, trades: Trade[]):
  { positions: Position[]; account: Account | null; applied: Trade[] } {
  const since = account?.reportDate;
  const applied = since ? trades.filter((t) => t.tradeDate > since)
    .sort((a, b) => (a.tradeDate + (a.tradeTime ?? "")).localeCompare(b.tradeDate + (b.tradeTime ?? ""))) : [];
  // Quantity 0 = a placeholder for a stock bought today (it carries the live quote), real only with its trades.
  if (!applied.length) return { positions: positions.filter((p) => Math.abs(p.quantity) > 1e-9), account, applied };
  const base = account?.base ?? "USD";
  const byConid = new Map(positions.map((p) => [p.conid, { ...p }]));
  let cash = account?.cash ?? null;
  const newToday = new Set<string>();
  for (const t of applied) {
    const p = byConid.get(t.conid);
    if (!p || p.quantity === 0) newToday.add(t.conid);
    if (p) {
      const before = p.quantity;
      p.quantity = before + t.quantity;
      if (p.costBasis !== null) {
        p.costBasis = Math.sign(t.quantity) === Math.sign(before) || before === 0
          ? p.costBasis + t.quantity * t.price * t.multiplier     // adding to the position
          : p.costBasis * (Math.abs(before) > 0 ? Math.max(0, p.quantity / before) : 0);   // reducing it: average cost
      }
    } else if (t.currency === base || t.currency === "USD" && base === "USD") {
      byConid.set(t.conid, {
        conid: t.conid, symbol: t.symbol, description: t.description, assetClass: t.assetClass, currency: t.currency,
        quantity: t.quantity, multiplier: t.multiplier, costBasis: t.quantity * t.price * t.multiplier, closePrice: t.price,
        fxToBase: 1, lastPrice: null, prevClose: null, quoteAt: null,
      });
    }
    if (cash !== null && t.currency === base) cash += t.netCash ?? -t.quantity * t.price * t.multiplier;
  }
  return {
    positions: [...byConid.values()].filter((p) => Math.abs(p.quantity) > 1e-9).map((p) =>
      // Bought today from nothing: today's change is against the purchase price, not yesterday's close.
      newToday.has(p.conid) && p.costBasis !== null ? { ...p, prevClose: p.costBasis / (p.quantity * p.multiplier) } : p),
    account: account && { ...account, cash },
    applied,
  };
}

export function portfolio(positions: Position[], account: Account | null): Portfolio {
  const rows = positions.map((p) => {
    const quoted = p.lastPrice !== null && p.lastPrice > 0;
    const price = quoted ? p.lastPrice! : p.closePrice ?? 0;
    const unit = p.quantity * p.multiplier * p.fxToBase;
    const value = price * unit;
    const dayChange = quoted && p.prevClose ? (price - p.prevClose) * unit : null;
    const dayPct = quoted && p.prevClose ? price / p.prevClose - 1 : null;
    const cost = p.costBasis === null ? null : p.costBasis * p.fxToBase;
    const pnl = cost === null ? null : value - cost;
    return { ...p, price, quoted, value, dayChange, dayPct, pnl, pnlPct: pnl !== null && cost ? pnl / Math.abs(cost) : null, weight: 0 };
  });
  const invested = rows.reduce((s, r) => s + r.value, 0);
  const gross = rows.reduce((s, r) => s + Math.abs(r.value), 0);
  for (const r of rows) r.weight = gross ? Math.abs(r.value) / gross : 0;
  rows.sort((a, b) => Math.abs(b.value) - Math.abs(a.value) || a.symbol.localeCompare(b.symbol));

  const cash = account?.cash ?? 0;
  const total = invested + cash;
  const moved = rows.filter((r) => r.dayChange !== null);
  const dayChange = moved.length ? moved.reduce((s, r) => s + r.dayChange!, 0) : null;
  const before = dayChange === null ? 0 : total - dayChange;
  const withCost = rows.filter((r) => r.pnl !== null);
  const pnl = withCost.length ? withCost.reduce((s, r) => s + r.pnl!, 0) : null;
  const cost = withCost.reduce((s, r) => s + (r.value - r.pnl!), 0);
  const stamps = rows.map((r) => r.quoteAt).filter((t): t is number => t !== null);
  return {
    holdings: rows, invested, cash, total,
    dayChange, dayPct: dayChange !== null && before > 0 ? dayChange / before : null,
    pnl, pnlPct: pnl !== null && cost > 0 ? pnl / cost : null,
    quoteAt: stamps.length ? Math.max(...stamps) : null,
    unquoted: rows.filter((r) => !r.quoted).length,
  };
}

// ---------- value over time, deposits and a real return ----------
export type CashTx = { id: string; day: string; type: string; currency: string; amount: number; amountBase: number; symbol: string | null; description: string | null };
export type DailyValue = { day: string; nav: number; spx: number | null; flow: number };   // flow: deposits − withdrawals counted on this day, base currency
export const isDeposit = (type: string) => /deposit|withdraw/i.test(type);

// Each deposit/withdrawal is counted on the first value day on or after it (a weekend deposit shows on Monday's value).
// Money that arrived on or before the first value day is already inside that day's value.
export function attachFlows(rows: DailyValue[], tx: CashTx[]): DailyValue[] {
  const out = rows.map((r) => ({ ...r, flow: 0 }));
  if (!out.length) return out;
  for (const t of tx) {
    if (!isDeposit(t.type) || t.day <= out[0].day) continue;
    const i = out.findIndex((r) => r.day >= t.day);
    if (i > 0) out[i].flow = Math.round((out[i].flow + t.amountBase) * 100) / 100;
  }
  return out;
}

// Time-weighted return: each day's change in value minus the money that came in that day, chained.
// Deposits do not count as gains, and the result is comparable with an index. Also the S&P 500 over the
// same days (carried over days without a close) and the money put in over the period.
export function realReturn(rows: DailyValue[]): { points: { day: string; ret: number; spx: number | null }[]; deposits: number; gain: number } {
  const points: { day: string; ret: number; spx: number | null }[] = [];
  let growth = 1, deposits = 0, spx0: number | null = null, spxLast: number | null = null;
  rows.forEach((r, i) => {
    if (i > 0) {
      const prev = rows[i - 1].nav;
      if (prev > 0) growth *= (r.nav - r.flow) / prev;
      deposits += r.flow;
    }
    if (r.spx !== null) { spx0 ??= r.spx; spxLast = r.spx; }
    points.push({ day: r.day, ret: growth - 1, spx: spx0 !== null && spxLast !== null ? spxLast / spx0 - 1 : null });
  });
  const gain = rows.length ? rows[rows.length - 1].nav - rows[0].nav - deposits : 0;
  return { points, deposits: Math.round(deposits * 100) / 100, gain: Math.round(gain * 100) / 100 };
}
