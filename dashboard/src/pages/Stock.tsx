import { useEffect, useRef, useState } from "react";
import { fetchStockChart, fetchStockInfo, fetchStockSummary, type Report, type StockChart, type StockInfo, type StockSummary } from "../lib/api";
import { longDay, relativeHe } from "../lib/time";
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
export function Stock({ holding, account, onBack, load = fetchStockChart, loadInfo = fetchStockInfo, loadSummary = fetchStockSummary }: {
  holding: Holding; account: Account | null; onBack: () => void;
  load?: (symbol: string, range: StockRange) => Promise<StockChart>;
  loadInfo?: (symbol: string) => Promise<StockInfo>;
  loadSummary?: (symbol: string) => Promise<StockSummary | null>;
}) {
  const [summary, setSummary] = useState<StockSummary | null>(null);
  useEffect(() => {
    let on = true;
    setSummary(null);
    loadSummary(holding.symbol).then((s) => { if (on) setSummary(s); }).catch(() => { /* the page works without it */ });
    return () => { on = false; };
  }, [holding.symbol, loadSummary]);
  const [info, setInfo] = useState<StockInfo | null>(null);
  useEffect(() => {
    let on = true;
    setInfo(null);
    loadInfo(holding.symbol).then((i) => { if (on) setInfo(i); }).catch(() => { /* the page works without it */ });
    return () => { on = false; };
  }, [holding.symbol, loadInfo]);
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
        <div className="stock-head"><strong dir="ltr">{h.symbol}</strong><span className="muted" dir="ltr">{info?.profile?.name || m?.name || h.description}</span></div>
        {info?.profile?.industry && <div className="muted small" dir="ltr">{info.profile.industry}</div>}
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

      {summary ? (
        <section className="card">
          <div className="card-head"><div>
            <h2>סיכום יומי</h2>
            {summary.at !== null && <p className="muted small">נכתב {relativeHe(summary.at)}, {stamp(summary.at, true)}</p>}
          </div></div>
          <dl className="brief">
            <div><dt>מה קרה במחיר</dt><dd dir="auto">{summary.price}</dd></div>
            <div><dt>מה עולה מהחדשות</dt><dd dir="auto">{summary.news}</dd></div>
            <div><dt>הדוח הרבעוני הבא</dt><dd dir="auto">{summary.earnings}</dd></div>
          </dl>
          <p className="note small">הסיכום נכתב אוטומטית על ידי Claude מנתונים ציבוריים, פעם ביום אחרי סגירת המסחר. הוא מידע בלבד, לא המלצה לקנות או למכור, ועלול לטעות.</p>
        </section>
      ) : account?.summaryError ? <p className="alert alert-error" dir="auto">⚠ הסיכום היומי לא נכתב: {account.summaryError}</p> : null}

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

      {info && (info.profile || info.metrics || info.earnings) && (
        <section>
          <h2 className="section-title">על החברה</h2>
          <div className="stock-tiles">
            <Fact label="שווי שוק" value={info.profile?.marketCap ? "$" + compact(info.profile.marketCap) : null} sub={info.profile?.exchange.split(" ")[0]} />
            <Fact label="מכפיל רווח (P/E)" value={info.metrics?.pe != null && info.metrics.pe > 0 ? info.metrics.pe.toFixed(1) : null} sub={info.metrics?.eps != null && info.metrics.eps < 0 ? "החברה מפסידה, אין מכפיל" : "מחיר חלקי רווח שנתי למניה"} />
            <Fact label="רווח למניה (12 חודשים)" value={info.metrics?.eps != null ? (info.metrics.eps < 0 ? "−" : "") + usd(Math.abs(info.metrics.eps)) : null} />
            <Fact label="צמיחת הכנסות (שנה)" value={info.metrics?.revenueGrowth != null ? signedPct(info.metrics.revenueGrowth / 100) : null} sub={info.metrics?.netMargin != null ? `שולי רווח נקי ${info.metrics.netMargin.toFixed(1)}%` : undefined} />
            <Fact label="תשואת דיבידנד" value={info.metrics?.dividendYield ? info.metrics.dividendYield.toFixed(2) + "%" : null} empty="לא מחלקת" />
            <Fact label="בטא (תנודתיות מול השוק)" value={info.metrics?.beta != null ? info.metrics.beta.toFixed(2) : null} sub={info.metrics?.beta != null ? (info.metrics.beta > 1.2 ? "תנודתית יותר מהשוק" : info.metrics.beta < 0.8 ? "תנודתית פחות מהשוק" : "דומה לשוק") : undefined} />
            <Fact label="הדוח הרבעוני הבא" value={info.earnings ? longDay(info.earnings.date) : null} empty="לא פורסם תאריך"
              sub={info.earnings ? `${info.earnings.hour === "amc" ? "אחרי הסגירה" : info.earnings.hour === "bmo" ? "לפני הפתיחה" : "השעה לא ידועה"}${info.earnings.epsEstimate != null ? ` · צפי רווח למניה ${(info.earnings.epsEstimate < 0 ? "−" : "") + usd(Math.abs(info.earnings.epsEstimate))}` : ""}` : undefined} />
          </div>
        </section>
      )}

      {info && (info.earnings || info.reports.length > 0) && <EarningsBoard next={info.earnings} reports={info.reports} />}

      {info?.analysts && <Analysts a={info.analysts} />}

      {info && info.news.length > 0 && (
        <section className="card">
          <h2>חדשות אחרונות</h2>
          <ul className="news">
            {info.news.map((x) => (
              <li key={x.url}>
                <a href={x.url} target="_blank" rel="noopener noreferrer" dir="ltr">{x.headline}</a>
                <small className="muted">{x.source}{x.at ? ` · ${relativeHe(x.at)}` : ""}</small>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="note small">
        המחירים ממקור ציבורי ועשויים להיות שונים מעט מ-IBKR. העמוד מציג נתונים בלבד, לא המלצה לקנות או למכור.
      </p>
    </div>
  );
}

function Fact({ label, value, sub, empty = "אין נתון" }: { label: string; value: string | null; sub?: string; empty?: string }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className={value === null ? "tile-value muted fact-empty" : "tile-value num"}>{value ?? empty}</div>
      {sub && value !== null && <div className="delta muted">{sub}</div>}
    </div>
  );
}

// Quarterly reports: the next one, and the last ones as expected vs actual earnings per share (and revenue when
// known), with how the share price moved on the first trading day after each. Facts only.
const eps = (n: number | null) => (n === null ? "—" : (n < 0 ? "−" : "") + usd(Math.abs(n)));
const quarterName = (r: Report) => r.period
  ? new Intl.DateTimeFormat("he-IL", { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${r.period}T00:00:00Z`))
  : `Q${r.quarter} ${r.year}`;
const hourName = (h: string) => (h === "amc" ? "אחרי הסגירה" : h === "bmo" ? "לפני הפתיחה" : "השעה לא ידועה");
export function EarningsBoard({ next, reports }: { next: StockInfo["earnings"]; reports: Report[] }) {
  const done = reports.filter((r) => r.epsActual !== null && r.epsEstimate !== null);
  const beats = done.filter((r) => r.epsActual! >= r.epsEstimate!).length;
  const chron = [...done].reverse();   // oldest first, drawn left to right
  const hi = Math.max(...chron.flatMap((r) => [Math.abs(r.epsActual!), Math.abs(r.epsEstimate!)]), 0.01);
  const daysTo = next ? Math.round((Date.parse(`${next.date}T12:00:00Z`) - Date.now()) / 86400e3) : null;
  return (
    <section className="card">
      <div className="card-head"><div>
        <h2>לוח דוחות רבעוניים</h2>
        {done.length > 0 && <p className="muted small">הרווח למניה עבר את התחזית ב-<strong className="num">{beats}</strong> מתוך <span className="num">{done.length}</span> הדוחות האחרונים</p>}
      </div></div>

      {next && (
        <div className="er-next">
          <div>
            <div className="tile-label">הדוח הבא</div>
            <div className="er-next-date">{longDay(next.date)}</div>
            <div className="muted small">{hourName(next.hour)}{daysTo !== null && daysTo >= 0 ? ` · ${daysTo === 0 ? "היום" : daysTo === 1 ? "מחר" : `בעוד ${daysTo} ימים`}` : ""}</div>
          </div>
          <div><div className="tile-label">צפי רווח למניה</div><div className="er-next-num num">{eps(next.epsEstimate)}</div></div>
          {next.revenueEstimate != null && <div><div className="tile-label">צפי הכנסות</div><div className="er-next-num num">${compact(next.revenueEstimate)}</div></div>}
        </div>
      )}

      {chron.length > 0 && (
        <div className="er-bars" dir="ltr" role="img" aria-label={chron.map((r) => `${quarterName(r)}: צפי ${eps(r.epsEstimate)}, בפועל ${eps(r.epsActual)}`).join("; ")}>
          {chron.map((r) => {
            const beat = r.epsActual! >= r.epsEstimate!;
            return (
              <div className="er-col" key={`${r.year}-${r.quarter}`}>
                <div className="er-pair">
                  <i className="er-est" style={{ height: `${(Math.abs(r.epsEstimate!) / hi) * 100}%` }} title={`צפי ${eps(r.epsEstimate)}`} />
                  <i className={`er-act${beat ? " beat" : " miss"}`} style={{ height: `${(Math.abs(r.epsActual!) / hi) * 100}%` }} title={`בפועל ${eps(r.epsActual)}`} />
                </div>
                <div className="er-val num">{eps(r.epsActual)}</div>
                <div className="muted small">{quarterName(r)}</div>
              </div>
            );
          })}
        </div>
      )}
      {chron.length > 0 && <div className="an-legend er-legend"><span><i className="sw er-est" />צפי האנליסטים</span><span><i className="sw er-act beat" />בפועל, מעל הצפי</span><span><i className="sw er-act miss" />בפועל, מתחת לצפי</span></div>}

      {reports.length > 0 && (
        <div className="table-wrap">
          <table className="er-table">
            <thead><tr><th>רבעון</th><th>תאריך הדוח</th><th>רווח למניה: צפי</th><th>בפועל</th><th>הפתעה</th><th>הכנסות: צפי / בפועל</th><th>המניה ביום שאחרי</th></tr></thead>
            <tbody>
              {reports.map((r) => {
                const surprise = r.epsActual !== null && r.epsEstimate ? (r.epsActual - r.epsEstimate) / Math.abs(r.epsEstimate) : null;
                return (
                  <tr key={`${r.year}-${r.quarter}`}>
                    <td>{quarterName(r)}</td>
                    <td>{r.date ? <>{longDay(r.date)}{r.hour ? <small className="muted"> · {hourName(r.hour)}</small> : null}</> : <span className="muted">—</span>}</td>
                    <td className="num">{eps(r.epsEstimate)}</td>
                    <td className="num"><strong>{eps(r.epsActual)}</strong></td>
                    <td className={`num pf${tone(surprise)}`}>{surprise === null ? "—" : signedPct(surprise)}</td>
                    <td className="num">{r.revenueActual !== null ? <>{r.revenueEstimate !== null ? `$${compact(r.revenueEstimate)} / ` : ""}<strong>${compact(r.revenueActual)}</strong></> : "—"}</td>
                    <td className={`num pf${tone(r.move)}`}>{r.move === null ? "—" : signedPct(r.move)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="note small">נתונים מ-Finnhub. תאריך הדוח, ההכנסות ותגובת המניה ידועים רק לדוחות האחרונים. מידע בלבד, לא המלצה.</p>
    </section>
  );
}

// What Wall Street analysts currently say, as counts. Information, not this dashboard's advice.
function Analysts({ a }: { a: NonNullable<StockInfo["analysts"]> }) {
  const groups = [
    { key: "buy", label: "קנייה", n: a.strongBuy + a.buy },
    { key: "hold", label: "החזקה", n: a.hold },
    { key: "sell", label: "מכירה", n: a.sell + a.strongSell },
  ];
  const total = groups.reduce((s, g) => s + g.n, 0);
  if (!total) return null;
  return (
    <section className="card">
      <div className="card-head"><div>
        <h2>דעת האנליסטים</h2>
        <p className="muted small">{total} אנליסטים שמסקרים את המניה, מעודכן ל-{longDay(a.period)}</p>
      </div></div>
      <div className="an-bar" role="img" aria-label={groups.map((g) => `${g.label}: ${g.n}`).join(", ")}>
        {groups.filter((g) => g.n > 0).map((g) => <span key={g.key} className={`an-${g.key}`} style={{ flexGrow: g.n }} />)}
      </div>
      <div className="an-legend">
        {groups.map((g) => <span key={g.key}><i className={`sw an-${g.key}`} />{g.label} <strong className="num">{g.n}</strong> <span className="muted num">({pct(g.n / total)})</span></span>)}
      </div>
      <p className="note small">זה מידע על עמדות של אנליסטים בשוק, לא המלצה של המערכת ולא ייעוץ השקעות.</p>
    </section>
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
export function PriceChart({ points, intraday, refLine, cost, dim, fmt = usd, label = "מחיר", other, otherLabel }: {
  points: { t: number; c: number }[]; intraday: boolean; refLine: number | null; cost: number | null; dim: boolean;
  fmt?: (n: number) => string; label?: string;
  other?: (number | null)[]; otherLabel?: string;   // a second series on the same scale and days (dashed), e.g. the S&P 500
}) {
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 600, H = 220, pad = 10;
  const values = points.map((p) => p.c);
  const others = (other ?? []).filter((v): v is number => v !== null);
  const lo = Math.min(...values, ...others, refLine ?? Infinity), hi = Math.max(...values, ...others, refLine ?? -Infinity), span = hi - lo || 1;
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => pad + (1 - (v - lo) / span) * (H - 2 * pad);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.c).toFixed(1)}`).join("");
  let started = false;
  const otherLine = (other ?? []).map((v, i) => {
    if (v === null) return "";
    const s = `${started ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; started = true; return s;
  }).join("");
  const otherAt = hover === null ? null : other?.[hover] ?? null;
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
      <div className="price-read num">{at ? <><strong>{fmt(at.c)}</strong>{otherAt !== null && <span className="muted"> · {otherLabel} {fmt(otherAt)}</span>} · {stamp(at.t, intraday)}</> :<span className="muted">{stamp(points[0].t, intraday)} – {stamp(points[points.length - 1].t, intraday)}</span>}</div>
      <div className="price-plot" ref={box} onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setHover(null)}
        role="img" aria-label={`${label} מ-${fmt(values[0])} עד ${fmt(values[values.length - 1])}, נמוך ${fmt(Math.min(...values))}, גבוה ${fmt(Math.max(...values))}`}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          <path className="price-area" d={`${line}L${W},${H}L0,${H}Z`} />
          {refLine !== null && <line className="price-ref" x1={0} x2={W} y1={y(refLine)} y2={y(refLine)} />}
          {showCost && <line className="price-cost" x1={0} x2={W} y1={y(cost!)} y2={y(cost!)} />}
          {otherLine && <path className="price-other" d={otherLine} />}
          <path className="price-line" d={line} />
        </svg>
        <span className="price-tag hi num">{fmt(Math.max(...values))}</span>
        <span className="price-tag lo num">{fmt(Math.min(...values))}</span>
        {showCost && <span className="price-tag cost" style={{ top: `${(y(cost!) / H) * 100}%` }}>מחיר הקנייה שלך</span>}
        {hover !== null && at && <>
          <i className="price-cursor" style={{ left: `${(x(hover) / W) * 100}%` }} />
          <i className="price-point" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(at.c) / H) * 100}%` }} />
        </>}
      </div>
    </div>
  );
}
