import { useEffect, useRef, useState } from "react";
import { cashBox, type Day, type Withdrawal } from "../lib/data";
import { money } from "../lib/format";
import { addDays, daysInclusive, longDay, shortDay, todayPT } from "../lib/time";

const cents = (n: number) => Math.round(n * 100);
const SPANS = [{ n: 30, label: "30 יום" }, { n: 90, label: "90 יום" }, { n: 0, label: "הכל" }] as const;

// "In the box now": the balance, what came in since the last withdrawal, and the balance over time as a line
// that draws itself each time the app is opened or brought back to the front. Milestones on the line: dates
// along the bottom, the highest and lowest balance as guide lines, every withdrawal as a marked drop, and a
// readout of the day under the finger or the mouse.
// `chartOnly` (the cash page, whose hero already shows the balance) keeps just the chart under a title.
export function WalletCard({ days, withdrawals, chartOnly = false }: { days: Day[]; withdrawals: Withdrawal[]; chartOnly?: boolean }) {
  const box = cashBox(days, withdrawals);
  const last = withdrawals[0];   // newest first
  const sinceLast = last ? days.filter((d) => d.day > last.on).reduce((s, d) => s + cents(d.earnings), 0) / 100 : box.earned;

  const [spanN, setSpanN] = useState<number>(30);
  const today = todayPT();
  const first = days.length ? days.reduce((m, d) => (d.day < m ? d.day : m), days[0].day) : today;
  const allN = Math.max(2, daysInclusive(first, today));
  const N = spanN ? Math.min(spanN, allN) : allN;
  const from = addDays(today, -(N - 1));

  // Balance at the end of each Leap day: everything earned so far minus everything withdrawn so far.
  const byDay = new Map(days.map((d) => [d.day, cents(d.earnings)]));
  let earned = days.filter((d) => d.day < from).reduce((s, d) => s + cents(d.earnings), 0);
  const pts: { day: string; bal: number; got: number; out: number }[] = [];
  for (let i = 0; i < N; i++) {
    const day = addDays(from, i);
    const got = byDay.get(day) ?? 0;
    earned += got;
    const outTotal = withdrawals.filter((w) => w.on <= day).reduce((s, w) => s + cents(w.amount), 0);
    const out = withdrawals.filter((w) => w.on === day).reduce((s, w) => s + cents(w.amount), 0);
    pts.push({ day, bal: (earned - outTotal) / 100, got: got / 100, out: out / 100 });
  }
  const series = pts.map((p) => p.bal);
  const lo = Math.min(...series), hi = Math.max(...series), span = hi - lo || 1;
  const W = 300, H = 120, pad = 10;
  const xPct = (i: number) => (i / (N - 1)) * 100;
  const yPct = (v: number) => ((pad + (1 - (v - lo) / span) * (H - 2 * pad)) / H) * 100;
  const line = series.map((v, i) => `${i ? "L" : "M"}${((xPct(i) / 100) * W).toFixed(1)},${((yPct(v) / 100) * H).toFixed(1)}`).join("");
  const iHi = series.lastIndexOf(hi), iLo = series.indexOf(lo);
  const drops = pts.map((p, i) => ({ ...p, i })).filter((p) => p.out > 0);
  const ticks = [0, Math.round((N - 1) / 2), N - 1];

  // Replay the draw-in animation whenever the app comes back to the foreground (a home-screen app is
  // resumed, not reloaded), by remounting the chart under a new key.
  const [run, setRun] = useState(0);
  useEffect(() => {
    const onVis = () => { if (!document.hidden) setRun((n) => n + 1); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // The day under the pointer (mouse hover, or a finger pressed on the chart).
  const plot = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const pick = (clientX: number) => {
    const r = plot.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    setAt(Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * (N - 1)));
  };
  const cur = at !== null ? pts[at] : null;

  return (
    <section className="wallet">
      {chartOnly ? <h2 className="wallet-title">היתרה בקופה לאורך זמן</h2> : <>
        <div className="tile-label">בקופה עכשיו</div>
        <div className={`wallet-value num${box.balance < 0 ? " negative" : ""}`}>{money(box.balance)}</div>
        <span className="chip-soft">+ <span className="num">{money(sinceLast)}</span> {last ? `מאז המשיכה ב-${longDay(last.on)}` : "מאז ההתחלה"}</span>
      </>}

      <div className="wallet-span" role="group" aria-label="טווח הגרף">
        {SPANS.map((s) => (
          <button key={s.n} type="button" className={spanN === s.n ? "on" : undefined} onClick={() => { setSpanN(s.n); setAt(null); }}>{s.label}</button>
        ))}
      </div>

      <div className="wallet-chart" key={`${run}-${N}`} dir="ltr" ref={plot}
        role="img" aria-label={`היתרה מ-${longDay(pts[0].day)}: מ-${money(series[0])} ל-${money(series[N - 1])}, שיא ${money(hi)}`}
        onPointerMove={(e) => pick(e.clientX)} onPointerDown={(e) => pick(e.clientX)} onPointerLeave={() => setAt(null)}>
        {/* guide lines for the highest and lowest balance in the range */}
        <i className="wallet-guide" style={{ top: `${yPct(hi)}%` }}><span className="num">{money(hi)}</span></i>
        {hi !== lo && <i className="wallet-guide low" style={{ top: `${yPct(lo)}%` }}><span className="num">{money(lo)}</span></i>}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          <path className="wallet-area" d={`${line}L${W},${H}L0,${H}Z`} />
          <path className="wallet-line" d={line} />
        </svg>
        {/* withdrawals: a dashed line on the day the money left, with the amount */}
        {drops.map((d) => (
          <i key={d.day} className="wallet-drop" style={{ left: `${xPct(d.i)}%` }} title={`משיכה ${money(d.out)} ב-${longDay(d.day)}`}>
            <span className="num">−{money(d.out)}</span>
          </i>
        ))}
        {iHi !== N - 1 && <i className="wallet-peak" style={{ left: `${xPct(iHi)}%`, top: `${yPct(hi)}%` }} />}
        {iLo !== N - 1 && hi !== lo && iLo !== 0 && <i className="wallet-peak low" style={{ left: `${xPct(iLo)}%`, top: `${yPct(lo)}%` }} />}
        <i className="wallet-dot" style={{ top: `${yPct(series[N - 1])}%` }} />
        {cur && at !== null && <>
          <i className="wallet-cross" style={{ left: `${xPct(at)}%` }} />
          <i className="wallet-hit" style={{ left: `${xPct(at)}%`, top: `${yPct(cur.bal)}%` }} />
          <div className={`wallet-tip${at > (N - 1) / 2 ? " left" : ""}`} style={{ left: `${xPct(at)}%` }} dir="rtl">
            <strong className="num">{money(cur.bal)}</strong>
            <span className="muted">{longDay(cur.day)}</span>
            <span>הכנסה <span className="num">{money(cur.got)}</span></span>
            {cur.out > 0 && <span className="wallet-tip-out">משיכה <span className="num">{money(cur.out)}</span></span>}
          </div>
        </>}
      </div>
      <div className="wallet-axis muted" dir="ltr">
        {ticks.map((i, k) => <span key={k} className="num" style={{ left: `${xPct(i)}%` }}>{shortDay(pts[i].day)}</span>)}
      </div>
      <div className="wallet-cap muted">היתרה בכל סוף יום · קו מקווקו = משיכה · נגיעה בגרף מציגה יום</div>
    </section>
  );
}
