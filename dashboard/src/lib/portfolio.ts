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
