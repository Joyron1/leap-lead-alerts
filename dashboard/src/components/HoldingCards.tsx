import { useRef } from "react";
import type { Holding } from "../lib/portfolio";
import type { Sparks } from "../lib/api";
import { pct } from "../lib/format";

// The holdings as a swipeable row of cards (scroll-snap). Each card: the share of the portfolio as a ring, price
// and today's move, the last month's line and range, and the position's figures as a small table.
const price = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });
const sPct = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + pct(Math.abs(n));
const tone = (n: number | null) => (n === null || n === 0 ? "" : n > 0 ? " up" : " down");

function Spark({ points, h = 64 }: { points: number[]; h?: number }) {
  if (points.length < 2) return <div className="hc-spark empty" style={{ height: h }}><span className="muted small">אין גרף חודשי</span></div>;
  const W = 300, pad = 3;
  const lo = Math.min(...points), hi = Math.max(...points), span = hi - lo || 1;
  const y = (v: number) => pad + (1 - (v - lo) / span) * (h - 2 * pad);
  const line = points.map((v, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const down = points[points.length - 1] < points[0];
  return (
    <svg className={`hc-spark${down ? " down" : ""}`} viewBox={`0 0 ${W} ${h}`} preserveAspectRatio="none" style={{ height: h, direction: "ltr" }} aria-hidden>
      <path className="hc-area" d={`${line}L${W},${h}L0,${h}Z`} />
      <path className="hc-line" d={line} />
    </svg>
  );
}

function WeightRing({ weight }: { weight: number }) {
  const r = 26, c = 2 * Math.PI * r;
  return (
    <svg className="hc-ring" viewBox="0 0 64 64" role="img" aria-label={`${pct(weight)} מהתיק`}>
      <circle cx="32" cy="32" r={r} className="hc-ring-bg" />
      <circle cx="32" cy="32" r={r} className="hc-ring-fg" strokeDasharray={`${c * Math.min(1, weight)} ${c}`} transform="rotate(-90 32 32)" />
      <text x="32" y="36" textAnchor="middle">{Math.round(weight * 100)}%</text>
    </svg>
  );
}

function Card({ h, spark, month, money, signed }: { h: Holding; spark: number[]; month: number | null; money: (n: number) => string; signed: (n: number) => string }) {
  const lo = spark.length ? Math.min(...spark) : null, hi = spark.length ? Math.max(...spark) : null;
  const at = lo !== null && hi !== null && hi > lo ? Math.min(1, Math.max(0, (h.price - lo) / (hi - lo))) : null;
  const avg = h.costBasis !== null && h.quantity ? h.costBasis / (h.quantity * h.multiplier) : null;
  return <>
    <div className="hc-top">
      <div className="hc-id">
        <strong className="hc-sym" dir="ltr">{h.symbol}</strong>
        <div className="hc-name muted" dir="ltr">{h.description}</div>
        <div className="hc-px"><span className="num">{price(h.price)}{h.quoted ? "" : " *"}</span>
          <span className={`num small pf${tone(h.dayPct)}`}>{h.dayPct === null ? "—" : `${h.dayPct > 0 ? "▲" : h.dayPct < 0 ? "▼" : ""} ${sPct(h.dayPct)}`}</span></div>
      </div>
      <div className="hc-weight-box"><WeightRing weight={h.weight} /><span className="muted small">מהתיק</span></div>
    </div>
    <Spark points={spark} />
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
    </tbody></table>
  </>;
}

// Touch screens swipe the row natively. With a mouse the row is dragged: while dragging, snapping is off and
// the click that ends a drag does not open the stock; on release the row settles on the nearest card,
// leaning toward the direction of the drag. No scrollbar and no arrows: the next card always peeks in.
function useDragScroll() {
  const row = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const swallow = useRef(false);
  const settle = (dx: number) => {
    const el = row.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    const edge = (r: DOMRect) => (rtl ? box.right - r.right : r.left - box.left);   // distance of a card from the start edge
    let best = 0, bestScore = Infinity;
    for (const c of Array.from(el.children) as HTMLElement[]) {
      const d = edge(c.getBoundingClientRect());
      // dragging toward the end (finger/mouse moving toward the start side) prefers the card ahead, and back.
      const toward = rtl ? dx > 0 : dx < 0;
      const bias = Math.abs(dx) > 30 ? (toward ? (d > 0 ? -0.5 : 0.5) : (d < 0 ? -0.5 : 0.5)) * c.offsetWidth : 0;
      const score = Math.abs(d + bias);
      if (score < bestScore) { bestScore = score; best = d; }
    }
    el.scrollBy({ left: rtl ? -best : best, behavior: "smooth" });
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || !row.current) return;
    drag.current = { x: e.clientX, left: row.current.scrollLeft, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current, el = row.current;
    if (!d || !el) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 5) return;
    if (!d.moved) { d.moved = true; el.classList.add("dragging"); el.setPointerCapture(e.pointerId); }
    el.scrollLeft = d.left - dx;
  };
  const end = (e: React.PointerEvent) => {
    const d = drag.current, el = row.current;
    drag.current = null;
    if (!d || !el || !d.moved) return;
    swallow.current = true;
    setTimeout(() => { swallow.current = false; }, 0);   // the click, if any, comes right after pointerup
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    settle(e.clientX - d.x);
    // Snapping comes back only once the settle animation has stopped, or the browser snaps back mid-way.
    let done = false;
    const release = () => { if (done) return; done = true; if (!drag.current?.moved) el.classList.remove("dragging"); el.removeEventListener("scrollend", release); };
    el.addEventListener("scrollend", release);
    setTimeout(release, 700);
  };
  // The click that follows a drag must not open the card under the mouse.
  const onClickCapture = (e: React.MouseEvent) => { if (swallow.current) { swallow.current = false; e.stopPropagation(); e.preventDefault(); } };
  return { ref: row, onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end, onClickCapture, onDragStart: (e: React.DragEvent) => e.preventDefault() };
}

export function HoldingCards({ holdings, sparks, money, onOpen }: {
  holdings: Holding[]; sparks: Sparks | null; money: (n: number) => string; onOpen?: (conid: string) => void;
}) {
  const dragProps = useDragScroll();
  const signed = (n: number) => (n > 0 ? "+" : "") + money(n);
  if (!holdings.length) return <section className="card"><p className="muted empty">אין אחזקות פתוחות.</p></section>;
  return (
    <section className="hc-wrap">
      <div className="hc-row-scroll" {...dragProps}>
        {holdings.map((h) => {
          const pts = (sparks?.[h.symbol] ?? []).map((p) => p.c);
          const month = pts.length > 1 ? (h.quoted ? h.price : pts[pts.length - 1]) / pts[0] - 1 : null;
          return (
            <article key={h.conid} className="hc-card" role={onOpen ? "button" : undefined} tabIndex={onOpen ? 0 : undefined}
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
