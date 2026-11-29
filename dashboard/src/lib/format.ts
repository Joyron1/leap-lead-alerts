// Sign before the currency symbol: −$217.55, never $-217.55.
const sign = (n: number) => (n < 0 && Math.abs(n) >= 0.005 ? "−" : "");

// ---------- display currency ----------
// Every amount in the data is US dollars (that is what Leap pays). The header toggle only changes how
// amounts are DISPLAYED: money()/moneyShort() multiply by the current USD→ILS rate. Entry stays in $.
export type Currency = "USD" | "ILS";
let cur: { code: Currency; rate: number } = { code: "USD", rate: 1 };
export function setDisplayCurrency(code: Currency, usdToIls: number) {
  cur = code === "ILS" && usdToIls > 0 ? { code, rate: usdToIls } : { code: "USD", rate: 1 };
}
export const displayCurrency = () => cur.code;
// Multiply a dollar value by this to get the displayed value (charts use it for clean axis ticks).
export const moneyScale = () => cur.rate;
const symbol = () => (cur.code === "ILS" ? "₪" : "$");

export const money = (n: number) => {
  const v = n * cur.rate;
  return sign(v) + symbol() + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

// Axis / compact: $0.6 · $12 · $1.2K
export const moneyShort = (n: number) => {
  const v = n * cur.rate, a = Math.abs(v);
  if (a >= 1000) return sign(v) + symbol() + (a / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 }) + "K";
  return sign(v) + symbol() + a.toLocaleString("en-US", { maximumFractionDigits: a < 10 ? 2 : 0 });
};

export const int = (n: number) => n.toLocaleString("en-US");

// Same scale as the Telegram alerts (fireMarks in lead-alert / leap-sync): one per full $10, max 10.
export const fireMarks = (payout: number) => "🔥".repeat(Math.max(0, Math.min(10, Math.floor(payout / 10))));
export const pct = (n: number) => (n * 100).toLocaleString("en-US", { maximumFractionDigits: 1 }) + "%";

export const change = (cur: number, prev: number): number | null =>
  prev > 0 ? (cur - prev) / prev : cur > 0 ? Infinity : null;

// Clean axis ticks: 0 / 5 / 10 / 15 …, top tick >= max.
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const top = Math.ceil(max / step - 1e-9) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
