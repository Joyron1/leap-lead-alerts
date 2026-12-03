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
