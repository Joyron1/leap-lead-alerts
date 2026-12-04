import { useRef } from "react";
import type { Holding } from "../lib/portfolio";
import type { Sparks } from "../lib/api";
import { pct } from "../lib/format";

// The holdings as a swipeable row of cards (scroll-snap), each with the figures of the old table and the last
// month's price line. Five looks; the owners pick one (CARD_STYLES), the choice is kept in this browser.
export const CARD_STYLES = [
  { key: 1, label: "קלאסי" },
  { key: 2, label: "גרף מלא" },
  { key: 3, label: "מינימלי" },
  { key: 4, label: "רווח במרכז" },
  { key: 5, label: "פרטים" },
] as const;
export type CardStyle = (typeof CARD_STYLES)[number]["key"];

const price = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });
const sPct = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + pct(Math.abs(n));
const tone = (n: number | null) => (n === null || n === 0 ? "" : n > 0 ? " up" : " down");

function Spark({ points, h = 56, area = true, className = "" }: { points: number[]; h?: number; area?: boolean; className?: string }) {
  if (points.length < 2) return <div className={`hc-spark empty ${className}`} style={{ height: h }}><span className="muted small">אין גרף חודשי</span></div>;
  const W = 300, pad = 3;
  const lo = Math.min(...points), hi = Math.max(...points), span = hi - lo || 1;
  const y = (v: number) => pad + (1 - (v - lo) / span) * (h - 2 * pad);
  const line = points.map((v, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const down = points[points.length - 1] < points[0];
  return (
    <svg className={`hc-spark${down ? " down" : ""} ${className}`} viewBox={`0 0 ${W} ${h}`} preserveAspectRatio="none" style={{ height: h, direction: "ltr" }} aria-hidden>
      {area && <path className="hc-area" d={`${line}L${W},${h}L0,${h}Z`} />}
      <path className="hc-line" d={line} />
    </svg>
  );
}

type CardProps = { h: Holding; spark: number[]; month: number | null; money: (n: number) => string; signed: (n: number) => string };

function Card1({ h, spark, month, money, signed }: CardProps) {
  return <>
    <div className="hc-top">
      <div><strong className="hc-sym" dir="ltr">{h.symbol}</strong><div className="hc-name muted" dir="ltr">{h.description}</div></div>
      <div className="hc-px"><div className="num">{price(h.price)}{h.quoted ? "" : " *"}</div><span className={`chip-soft day${tone(h.dayPct)}`}>{h.dayPct === null ? "—" : sPct(h.dayPct)}</span></div>
    </div>
    <Spark points={spark} />
    <div className="muted small hc-month">חודש אחרון: <span className={`num pf${tone(month)}`}>{month === null ? "—" : sPct(month)}</span></div>
    <dl className="hc-grid">
      <div><dt>שווי</dt><dd className="num">{money(h.value)}</dd></div>
      <div><dt>רווח / הפסד</dt><dd className={`num pf${tone(h.pnl)}`}>{h.pnl === null ? "—" : signed(h.pnl)}{h.pnlPct !== null && <small> {sPct(h.pnlPct)}</small>}</dd></div>
      <div><dt>כמות</dt><dd className="num">{qty(h.quantity)}</dd></div>
      <div><dt>רווח היום</dt><dd className={`num pf${tone(h.dayChange)}`}>{h.dayChange === null ? "—" : signed(h.dayChange)}</dd></div>
    </dl>
    <div className="hc-weight"><span style={{ width: `${Math.min(100, h.weight * 100)}%` }} /></div>
    <div className="muted small">{pct(h.weight)} מהתיק</div>
  </>;
}

function Card2({ h, spark, month, money, signed }: CardProps) {
  return <>
    <div className="hc-top">
      <strong className="hc-sym" dir="ltr">{h.symbol}</strong>
      <span className={`chip-soft day${tone(h.dayPct)}`}>{h.dayPct === null ? "—" : `${sPct(h.dayPct)} היום`}</span>
    </div>
    <div className="hc-big num">{money(h.value)}</div>
    <div className={`num pf${tone(h.pnl)} hc-sub`}>{h.pnl === null ? "—" : <>{signed(h.pnl)} {h.pnlPct !== null && `(${sPct(h.pnlPct)})`}</>}</div>
    <div className="hc-bleed"><Spark points={spark} h={110} /></div>
    <div className="hc-foot">
      <span><span className="muted">מחיר</span> <span className="num">{price(h.price)}</span></span>
      <span><span className="muted">חודש</span> <span className={`num pf${tone(month)}`}>{month === null ? "—" : sPct(month)}</span></span>
      <span><span className="muted">משקל</span> <span className="num">{pct(h.weight)}</span></span>
    </div>
  </>;
}

function Card3({ h, spark, month, money }: CardProps) {
  return <>
    <div className="hc-top">
      <div className="hc-mono" dir="ltr">{h.symbol.slice(0, 4)}</div>
      <div className="hc-px"><div className="hc-big num">{price(h.price)}</div>
        <div className={`num small pf${tone(h.dayPct)}`}>{h.dayPct === null ? "—" : `${h.dayPct > 0 ? "▲" : "▼"} ${sPct(h.dayPct)}`}</div></div>
    </div>
    <div className="hc-name muted" dir="ltr">{h.description}</div>
    <Spark points={spark} h={44} area={false} />
    <div className="hc-row"><span className="muted">שווי</span><span className="num">{money(h.value)}</span></div>
    <div className="hc-row"><span className="muted">חודש אחרון</span><span className={`num pf${tone(month)}`}>{month === null ? "—" : sPct(month)}</span></div>
    <div className="hc-row"><span className="muted">מול הקנייה</span><span className={`num pf${tone(h.pnlPct)}`}>{h.pnlPct === null ? "—" : sPct(h.pnlPct)}</span></div>
  </>;
}

function Card4({ h, spark, month, money, signed }: CardProps) {
  const r = 26, c = 2 * Math.PI * r;
  return <>
    <div className={`hc-band${tone(h.pnl)}`}>
      <div><strong className="hc-sym" dir="ltr">{h.symbol}</strong><div className="hc-name" dir="ltr">{h.description}</div></div>
      <svg className="hc-ring" viewBox="0 0 64 64" aria-label={`${pct(h.weight)} מהתיק`}>
        <circle cx="32" cy="32" r={r} className="hc-ring-bg" />
        <circle cx="32" cy="32" r={r} className="hc-ring-fg" strokeDasharray={`${c * Math.min(1, h.weight)} ${c}`} transform="rotate(-90 32 32)" />
        <text x="32" y="36" textAnchor="middle">{Math.round(h.weight * 100)}%</text>
      </svg>
    </div>
    <div className="hc-label muted">רווח / הפסד מול הקנייה</div>
    <div className={`hc-big num pf${tone(h.pnl)}`}>{h.pnl === null ? "—" : signed(h.pnl)}</div>
    <div className={`num pf${tone(h.pnlPct)}`}>{h.pnlPct === null ? "" : sPct(h.pnlPct)}</div>
    <Spark points={spark} h={48} />
    <div className="hc-foot">
      <span><span className="muted">שווי</span> <span className="num">{money(h.value)}</span></span>
      <span><span className="muted">היום</span> <span className={`num pf${tone(h.dayPct)}`}>{h.dayPct === null ? "—" : sPct(h.dayPct)}</span></span>
      <span><span className="muted">חודש</span> <span className={`num pf${tone(month)}`}>{month === null ? "—" : sPct(month)}</span></span>
    </div>
  </>;
}

function Card5({ h, spark, month, money, signed }: CardProps) {
  const lo = spark.length ? Math.min(...spark) : null, hi = spark.length ? Math.max(...spark) : null;
  const at = lo !== null && hi !== null && hi > lo ? Math.min(1, Math.max(0, (h.price - lo) / (hi - lo))) : null;
  const avg = h.costBasis !== null && h.quantity ? h.costBasis / (h.quantity * h.multiplier) : null;
  return <>
    <div className="hc-top">
      <div><strong className="hc-sym" dir="ltr">{h.symbol}</strong><div className="hc-name muted" dir="ltr">{h.description}</div></div>
      <div className="hc-px"><div className="num">{price(h.price)}</div><div className={`num small pf${tone(h.dayPct)}`}>{h.dayPct === null ? "—" : sPct(h.dayPct)}</div></div>
    </div>
    <Spark points={spark} h={64} />
    {at !== null && <>
      <div className="range-track hc-range" dir="ltr"><i style={{ left: `${at * 100}%` }} /></div>
      <div className="range-ends muted small" dir="ltr"><span className="num">{price(lo!)}</span><span>טווח החודש</span><span className="num">{price(hi!)}</span></div>
    </>}
    <table className="hc-table"><tbody>
      <tr><th>כמות</th><td className="num">{qty(h.quantity)}</td></tr>
      <tr><th>מחיר קנייה ממוצע</th><td className="num">{avg === null ? "—" : price(avg)}</td></tr>
      <tr><th>שווי</th><td className="num"><strong>{money(h.value)}</strong></td></tr>
      <tr><th>רווח היום</th><td className={`num pf${tone(h.dayChange)}`}>{h.dayChange === null ? "—" : signed(h.dayChange)}</td></tr>
      <tr><th>רווח / הפסד</th><td className={`num pf${tone(h.pnl)}`}>{h.pnl === null ? "—" : signed(h.pnl)}{h.pnlPct !== null && <small> {sPct(h.pnlPct)}</small>}</td></tr>
      <tr><th>חודש אחרון</th><td className={`num pf${tone(month)}`}>{month === null ? "—" : sPct(month)}</td></tr>
      <tr><th>משקל בתיק</th><td className="num">{pct(h.weight)}</td></tr>
    </tbody></table>
  </>;
}

const CARDS = { 1: Card1, 2: Card2, 3: Card3, 4: Card4, 5: Card5 } as const;

export function HoldingCards({ holdings, sparks, style, money, onOpen }: {
  holdings: Holding[]; sparks: Sparks | null; style: CardStyle; money: (n: number) => string; onOpen?: (conid: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const signed = (n: number) => (n > 0 ? "+" : "") + money(n);
  const Card = CARDS[style];
  // In a right-to-left page the "next" card is to the left.
  const step = (dir: 1 | -1) => {
    const el = row.current;
    if (!el) return;
    const w = (el.firstElementChild as HTMLElement | null)?.offsetWidth ?? 280;
    el.scrollBy({ left: -dir * (w + 12), behavior: "smooth" });
  };
  if (!holdings.length) return <section className="card"><p className="muted empty">אין אחזקות פתוחות.</p></section>;
  return (
    <section className="hc-wrap">
      <div className="hc-nav">
        <button className="icon-btn" onClick={() => step(-1)} aria-label="הכרטיס הקודם">›</button>
        <button className="icon-btn" onClick={() => step(1)} aria-label="הכרטיס הבא">‹</button>
      </div>
      <div className={`hc-row-scroll hc-s${style}`} ref={row}>
        {holdings.map((h) => {
          const pts = (sparks?.[h.symbol] ?? []).map((p) => p.c);
          const month = pts.length > 1 ? (h.quoted ? h.price : pts[pts.length - 1]) / pts[0] - 1 : null;
          return (
            <article key={h.conid} className={`hc-card hc-s${style}`} role={onOpen ? "button" : undefined} tabIndex={onOpen ? 0 : undefined}
              onClick={onOpen ? () => onOpen(h.conid) : undefined} onKeyDown={onOpen ? (e) => { if (e.key === "Enter") onOpen(h.conid); } : undefined}
              aria-label={onOpen ? `פתיחת העמוד של ${h.symbol}` : undefined}>
              <Card h={h} spark={pts} month={month} money={money} signed={signed} />
            </article>
          );
        })}
      </div>
    </section>
  );
}
