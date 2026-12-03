import { useEffect, useState } from "react";
import { cashBox, type Day, type Withdrawal } from "../lib/data";
import { money } from "../lib/format";
import { addDays, longDay, todayPT } from "../lib/time";

const DAYS = 30;
const cents = (n: number) => Math.round(n * 100);

// "In the box now": the balance, what came in since the last withdrawal, and the balance over the last
// 30 days as a line that draws itself each time the app is opened or brought back to the front.
export function WalletCard({ days, withdrawals }: { days: Day[]; withdrawals: Withdrawal[] }) {
  const box = cashBox(days, withdrawals);
  const last = withdrawals[0];   // newest first
  const sinceLast = last ? days.filter((d) => d.day > last.on).reduce((s, d) => s + cents(d.earnings), 0) / 100 : box.earned;

  // Balance at the end of each of the last 30 Leap days: everything earned so far minus everything withdrawn so far.
  const today = todayPT();
  const from = addDays(today, -(DAYS - 1));
  let earned = days.filter((d) => d.day < from).reduce((s, d) => s + cents(d.earnings), 0);
  const series: number[] = [];
  for (let i = 0; i < DAYS; i++) {
    const day = addDays(from, i);
    earned += cents(days.find((d) => d.day === day)?.earnings ?? 0);
    const out = withdrawals.filter((w) => w.on <= day).reduce((s, w) => s + cents(w.amount), 0);
    series.push((earned - out) / 100);
  }
  const lo = Math.min(...series), hi = Math.max(...series), span = hi - lo || 1;
  const W = 300, H = 80, pad = 6;
  const x = (i: number) => (i / (DAYS - 1)) * W;
  const y = (v: number) => pad + (1 - (v - lo) / span) * (H - 2 * pad);
  const line = series.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const endTop = (y(series[DAYS - 1]) / H) * 100;

  // Replay the draw-in animation whenever the app comes back to the foreground (a home-screen app is
  // resumed, not reloaded), by remounting the chart under a new key.
  const [run, setRun] = useState(0);
  useEffect(() => {
    const onVis = () => { if (!document.hidden) setRun((n) => n + 1); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  return (
    <section className="wallet">
      <div className="tile-label">בקופה עכשיו</div>
      <div className={`wallet-value num${box.balance < 0 ? " negative" : ""}`}>{money(box.balance)}</div>
      <span className="chip-soft">+ <span className="num">{money(sinceLast)}</span> {last ? `מאז המשיכה ב-${longDay(last.on)}` : "מאז ההתחלה"}</span>
      <div className="wallet-chart" key={run} dir="ltr" role="img" aria-label={`היתרה ב-${DAYS} הימים האחרונים: מ-${money(series[0])} ל-${money(series[DAYS - 1])}`}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          <path className="wallet-area" d={`${line}L${W},${H}L0,${H}Z`} />
          <path className="wallet-line" d={line} />
        </svg>
        <i className="wallet-dot" style={{ top: `${endTop}%` }} />
      </div>
      <div className="wallet-cap muted">היתרה ב-{DAYS} הימים האחרונים</div>
    </section>
  );
}
