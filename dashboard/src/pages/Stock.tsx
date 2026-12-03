import { useEffect, useRef, useState } from "react";
import { fetchStockChart, type StockChart } from "../lib/api";
import type { Account, Holding } from "../lib/portfolio";
import { pct } from "../lib/format";
import { moneyIn } from "./Portfolio";

export const STOCK_RANGES = [
  { key: "1d", label: "יום" }, { key: "5d", label: "שבוע" }, { key: "1mo", label: "חודש" },
  { key: "6mo", label: "חצי שנה" }, { key: "1y", label: "שנה" }, { key: "5y", label: "5 שנים" },
] as const;
export type StockRange = (typeof STOCK_RANGES)[number]["key"];

const RANGE_PHRASE: Record<StockRange, string> = {
  "1d": "ביום המסחר", "5d": "בשבוע האחרון", "1mo": "בחודש האחרון", "6mo": "בחצי השנה האחרונה", "1y": "בשנה האחרונה", "5y": "ב-5 השנים האחרונות",
};
const usd = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const compact = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const signedPct = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + pct(Math.abs(n));
const tone = (n: number | null) => (n === null || n === 0 ? "" : n > 0 ? " up" : " down");
const stamp = (t: number, intraday: boolean) => new Intl.DateTimeFormat("he-IL", intraday
  ? { timeZone: "Asia/Jerusalem", weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }
  : { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric" }).format(new Date(t));

// One holding: its price over time, the owners' position in it, and the day's market figures.
export function Stock({ holding, account, onBack, load = fetchStockChart }: {
  holding: Holding; account: Account | null; onBack: () => void;
  load?: (symbol: string, range: StockRange) => Promise<StockChart>;
}) {
  const [range, setRange] = useState<StockRange>("1y");
  const [data, setData] = useState<StockChart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cash = moneyIn(account?.base ?? "USD");
  const signed = (n: number) => (n > 0 ? "+" : "") + cash(n);

  useEffect(() => {
    let on = true;
    setBusy(true); setError(null);
    load(holding.symbol, range)
      .then((d) => { if (on) setData(d); })
      .catch((e) => { if (on) setError(String((e as Error)?.message ?? e)); })
      .finally(() => { if (on) setBusy(false); });
    return () => { on = false; };
  }, [holding.symbol, range, load]);

  const h = holding;
  const m = data?.meta;
  const price = h.quoted ? h.price : m?.price ?? h.price;
  const shares = h.quantity * h.multiplier;
  const avgCost = h.costBasis !== null && shares ? h.costBasis / shares : null;
  const pts = data?.points ?? [];
  const first = pts[0]?.c, last = pts[pts.length - 1]?.c;
  const base = range === "1d" && m?.prevClose ? m.prevClose : first;
  const moved = base && last ? last / base - 1 : null;

  return (
    <div className="stack">
      <button className="link back" onClick={onBack}>→ חזרה לתיק</button>

      <section className="wallet">
        <div className="stock-head"><strong dir="ltr">{h.symbol}</strong><span className="muted" dir="ltr">{m?.name || h.description}</span></div>
        <div className="wallet-value num">{usd(price)}</div>
        {h.dayPct !== null && h.prevClose !== null && (
          <span className={`chip-soft day${tone(h.dayPct)}`}>
            {h.dayPct > 0 ? "▲" : h.dayPct < 0 ? "▼" : "•"} <span className="num">{(price - h.prevClose > 0 ? "+" : "−") + usd(Math.abs(price - h.prevClose))}</span> (<span className="num">{signedPct(h.dayPct)}</span>) היום
          </span>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>מחיר המניה</h2>
            <p className="muted small">
              {moved === null ? (busy ? "טוען…" : "אין נתונים לטווח הזה")
                : <>שינוי {RANGE_PHRASE[range]}: <span className={`num pf${tone(moved)}`}>{signedPct(moved)}</span></>}
            </p>
          </div>
          <div className="segmented" role="radiogroup" aria-label="טווח הגרף">
            {STOCK_RANGES.map((r) => (
              <button key={r.key} role="radio" aria-checked={range === r.key} className={range === r.key ? "seg active" : "seg"} onClick={() => setRange(r.key)}>{r.label}</button>
            ))}
          </div>
        </div>
        {error ? <p className="field-msg bad" dir="auto">⚠ הגרף לא נטען: {error}</p>
          : pts.length > 1 ? <PriceChart points={pts} intraday={range === "1d" || range === "5d"} refLine={range === "1d" ? m?.prevClose ?? null : null} cost={avgCost} dim={busy} />
          : <p className="muted empty">{busy ? "טוען את הגרף…" : "אין נתוני מחיר לטווח הזה."}</p>}
      </section>

      <section>
        <h2 className="section-title">הפוזיציה שלך</h2>
        <div className="stock-tiles">
          <div className="tile"><div className="tile-label">שווי</div><div className="tile-value num">{cash(h.value)}</div><div className="delta muted"><span className="num">{pct(h.weight)}</span> מהמושקע בתיק</div></div>
          <div className="tile"><div className="tile-label">כמות</div><div className="tile-value num">{h.quantity.toLocaleString("en-US", { maximumFractionDigits: 4 })}</div><div className="delta muted">{h.assetClass === "STK" ? "מניות" : h.assetClass}</div></div>
          <div className="tile"><div className="tile-label">מחיר קנייה ממוצע</div><div className="tile-value num">{avgCost === null ? "—" : usd(avgCost)}</div><div className="delta muted">{h.costBasis === null ? "לא התקבל מ-IBKR" : <>עלות כוללת <span className="num">{usd(h.costBasis)}</span></>}</div></div>
          <div className="tile"><div className="tile-label">רווח / הפסד לא ממומש</div><div className={`tile-value num pf${tone(h.pnl)}`}>{h.pnl === null ? "—" : signed(h.pnl)}</div><div className="delta muted">{h.pnlPct === null ? "מול מחיר הקנייה" : <><span className="num">{signedPct(h.pnlPct)}</span> מול מחיר הקנייה</>}</div></div>
          <div className="tile"><div className="tile-label">רווח היום</div><div className={`tile-value num pf${tone(h.dayChange)}`}>{h.dayChange === null ? "—" : signed(h.dayChange)}</div><div className="delta muted">{h.dayPct === null ? "אין מחיר חי" : <span className="num">{signedPct(h.dayPct)}</span>}</div></div>
        </div>
      </section>

      {m && (
        <section>
          <h2 className="section-title">נתוני שוק</h2>
          <div className="stock-tiles">
            <RangeTile label="טווח היום" lo={m.dayLow} hi={m.dayHigh} at={price} />
            <RangeTile label="טווח 52 שבועות" lo={m.low52} hi={m.high52} at={price} />
            <div className="tile"><div className="tile-label">סגירה קודמת</div><div className="tile-value num">{h.prevClose ? usd(h.prevClose) : "—"}</div></div>
            <div className="tile"><div className="tile-label">מחזור היום</div><div className="tile-value num">{m.volume ? compact(m.volume) : "—"}</div><div className="delta muted">מניות שהחליפו ידיים</div></div>
          </div>
        </section>
      )}

      <p className="note small">
        המחירים ממקור ציבורי ועשויים להיות שונים מעט מ-IBKR. העמוד מציג נתונים בלבד, לא המלצה לקנות או למכור.
      </p>
    </div>
  );
}

function RangeTile({ label, lo, hi, at }: { label: string; lo: number | null; hi: number | null; at: number }) {
  if (lo === null || hi === null || !(hi > lo)) return <div className="tile"><div className="tile-label">{label}</div><div className="tile-value num">—</div></div>;
  const pos = Math.min(1, Math.max(0, (at - lo) / (hi - lo)));
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="range-ends" dir="ltr"><span className="num">{usd(lo)}</span><span className="num">{usd(hi)}</span></div>
      <div className="range-track" dir="ltr" role="img" aria-label={`המחיר הנוכחי נמצא ב-${pct(pos)} מהטווח`}><i style={{ left: `${pos * 100}%` }} /></div>
    </div>
  );
}

// Price line with a finger/mouse readout. Drawn left to right in time, whatever the page direction.
function PriceChart({ points, intraday, refLine, cost, dim }: {
  points: { t: number; c: number }[]; intraday: boolean; refLine: number | null; cost: number | null; dim: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 600, H = 220, pad = 10;
  const values = points.map((p) => p.c);
  const lo = Math.min(...values, refLine ?? Infinity), hi = Math.max(...values, refLine ?? -Infinity), span = hi - lo || 1;
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => pad + (1 - (v - lo) / span) * (H - 2 * pad);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.c).toFixed(1)}`).join("");
  const up = values[values.length - 1] >= (refLine ?? values[0]);
  const showCost = cost !== null && cost > lo && cost < hi;
  const at = hover === null ? null : points[hover];

  const move = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    setHover(Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * (points.length - 1)));
  };

  return (
    <div className={`price-chart${up ? "" : " down"}${dim ? " dim" : ""}`} dir="ltr">
      <div className="price-read num">{at ? <><strong>{usd(at.c)}</strong> · {stamp(at.t, intraday)}</> : <span className="muted">{stamp(points[0].t, intraday)} – {stamp(points[points.length - 1].t, intraday)}</span>}</div>
      <div className="price-plot" ref={box} onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setHover(null)}
        role="img" aria-label={`מחיר מ-${usd(values[0])} עד ${usd(values[values.length - 1])}, נמוך ${usd(Math.min(...values))}, גבוה ${usd(Math.max(...values))}`}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          <path className="price-area" d={`${line}L${W},${H}L0,${H}Z`} />
          {refLine !== null && <line className="price-ref" x1={0} x2={W} y1={y(refLine)} y2={y(refLine)} />}
          {showCost && <line className="price-cost" x1={0} x2={W} y1={y(cost!)} y2={y(cost!)} />}
          <path className="price-line" d={line} />
        </svg>
        <span className="price-tag hi num">{usd(Math.max(...values))}</span>
        <span className="price-tag lo num">{usd(Math.min(...values))}</span>
        {showCost && <span className="price-tag cost" style={{ top: `${(y(cost!) / H) * 100}%` }}>מחיר הקנייה שלך</span>}
        {hover !== null && at && <>
          <i className="price-cursor" style={{ left: `${(x(hover) / W) * 100}%` }} />
          <i className="price-point" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(at.c) / H) * 100}%` }} />
        </>}
      </div>
    </div>
  );
}
