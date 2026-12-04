import { useEffect, useState } from "react";
import { portfolio, realReturn, type Account, type Position, type Trade } from "../lib/portfolio";
import { fetchDaily, type DailyValue, type Market } from "../lib/api";
import { PriceChart } from "./Stock";
import { money, pct } from "../lib/format";
import { longDay, relativeHe } from "../lib/time";

const LIVE_MS = 6 * 60e3;   // quotes arrive every 2 minutes while the US market is open
const israelClock = (ts: number) =>
  new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));
const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });

// The $ / ₪ switch works on dollar amounts; an account in another base currency is shown as it is.
export const moneyIn = (base: string) => (n: number) => base === "USD" ? money(n)
  : new Intl.NumberFormat("en-US", { style: "currency", currency: base, maximumFractionDigits: 2 }).format(n).replace("-", "−");

// Over a chosen period: the real return (value change minus the money deposited, chained day by day) next
// to the S&P 500, or the portfolio's value itself (IBKR's own close figure), which includes deposits.
const VALUE_RANGES = [{ key: "1m", label: "חודש", days: 31 }, { key: "3m", label: "3 חודשים", days: 92 }, { key: "all", label: "הכול", days: 0 }] as const;
const signedPctOf = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + pct(Math.abs(n));
export function ValueHistory({ base, load = fetchDaily }: { base: string; load?: () => Promise<DailyValue[]> }) {
  const [rows, setRows] = useState<DailyValue[] | null>(null);
  const [range, setRange] = useState<(typeof VALUE_RANGES)[number]["key"]>("3m");
  const [mode, setMode] = useState<"ret" | "nav">("ret");
  useEffect(() => { load().then(setRows).catch(() => setRows([])); }, [load]);
  if (!rows || rows.length < 2) return null;
  const days = VALUE_RANGES.find((r) => r.key === range)!.days;
  const from = days ? new Date(Date.now() - days * 86400e3).toISOString().slice(0, 10) : "";
  const shown = rows.filter((r) => r.day >= from);
  if (shown.length < 2) return null;
  const fmt = moneyIn(base);
  const first = shown[0], last = shown[shown.length - 1];
  const rr = realReturn(shown);
  const ret = rr.points[rr.points.length - 1].ret, spxChange = rr.points[rr.points.length - 1].spx;
  const t = (day: string) => Date.parse(`${day}T21:00:00Z`);
  const tone = (n: number | null) => (n === null || n === 0 ? "" : n > 0 ? "up" : "down");
  return (
    <section className="card">
      <div className="card-head">
        <h2>{mode === "ret" ? "תשואת התיק מול S&P 500" : "שווי התיק לאורך זמן"}</h2>
        <div className="segmented" role="radiogroup" aria-label="תקופה">
          {VALUE_RANGES.map((r) => (
            <button key={r.key} role="radio" aria-checked={range === r.key} className={range === r.key ? "seg active" : "seg"} onClick={() => setRange(r.key)}>{r.label}</button>
          ))}
        </div>
      </div>
      <div className="segmented" role="radiogroup" aria-label="תצוגה" style={{ marginBottom: 8 }}>
        <button role="radio" aria-checked={mode === "ret"} className={mode === "ret" ? "seg active" : "seg"} onClick={() => setMode("ret")}>תשואה</button>
        <button role="radio" aria-checked={mode === "nav"} className={mode === "nav" ? "seg active" : "seg"} onClick={() => setMode("nav")}>שווי</button>
      </div>
      {mode === "ret" ? <>
        <PriceChart points={rr.points.map((p) => ({ t: t(p.day), c: p.ret }))} other={rr.points.map((p) => p.spx)} otherLabel="S&P 500"
          intraday={false} refLine={0} cost={null} dim={false} fmt={signedPctOf} label="תשואה" />
        <div className="tiles ret-tiles">
          <div className="tile"><div className="tile-label"><i className="legend-solid" />התיק</div><div className={`tile-value num pf ${tone(ret)}`}>{signedPctOf(ret)}</div></div>
          <div className="tile"><div className="tile-label"><i className="legend-dash" />S&amp;P 500</div><div className={`tile-value num pf ${tone(spxChange)}`}>{spxChange === null ? "—" : signedPctOf(spxChange)}</div></div>
          <div className="tile"><div className="tile-label">רווח / הפסד בכסף</div><div className={`tile-value num pf ${tone(rr.gain)}`}>{rr.gain >= 0 ? "+" : "−"}{fmt(Math.abs(rr.gain))}</div>
            {first.nav + rr.deposits > 0 && <div className="muted small num">{signedPctOf(rr.gain / (first.nav + rr.deposits))} מהכסף שבתיק ושהופקד</div>}</div>
        </div>
        <p className="muted small">
          מ-{longDay(first.day)} עד {longDay(last.day)}. התשואה לא כוללת את הכסף שהופקד בתקופה
          {rr.deposits !== 0 && <> (<span className="num">{fmt(rr.deposits)}</span>)</>}, ולכן אפשר להשוות אותה למדד.
          היא מחושבת יום אחרי יום, כמו שמחשבים תשואה של קרן: כל תקופה נספרת באותו משקל, בלי קשר לכמה כסף היה בתיק באותו זמן.
          לכן ירידה בתקופה שבה היה מעט כסף בתיק משפיעה עליה כמו ירידה בתקופה שבה היה הרבה. הרווח או ההפסד בכסף הוא השווי היום, פחות השווי בתחילת התקופה, פחות ההפקדות.
        </p>
      </> : <>
        <PriceChart points={shown.map((r) => ({ t: t(r.day), c: r.nav }))} intraday={false} refLine={null} cost={null} dim={false} fmt={fmt} label="שווי" />
        <p className="muted small">
          מ-<span className="num">{fmt(first.nav)}</span> ב-{longDay(first.day)} ל-<span className="num">{fmt(last.nav)}</span> ב-{longDay(last.day)}.
          {rr.deposits !== 0 && <> מתוך השינוי, <span className="num">{fmt(rr.deposits)}</span> הם הפקדות.</>}
        </p>
      </>}
    </section>
  );
}

// The owners' IBKR portfolio, read-only. Holdings come from IBKR once a day; prices move during US market hours.
export function Portfolio({ positions, account, onOpen, market, todayTrades = [], loadDaily = fetchDaily }: { positions: Position[]; account: Account | null; onOpen?: (conid: string) => void; market?: Market | null; todayTrades?: Trade[]; loadDaily?: () => Promise<DailyValue[]> }) {
  const p = portfolio(positions, account);
  const base = account?.base ?? "USD";
  const cash = moneyIn(base);
  const signed = (n: number) => (n > 0 ? "+" : "") + cash(n);
  const signedPct = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + pct(Math.abs(n));
  const tone = (n: number | null) => (n === null || n === 0 ? "" : n > 0 ? " up" : " down");
  const arrow = (n: number) => (n > 0 ? "▲" : n < 0 ? "▼" : "•");

  if (!account?.syncedAt && !positions.length) {
    return (
      <div className="stack">
        <section className="card">
          <h2>התיק ב-IBKR עוד לא מחובר</h2>
          <p className="muted">העמוד יתמלא אחרי שיוגדרו שני הסודות של IBKR Flex ב-Supabase והסנכרון הראשון ירוץ.</p>
          {account?.syncError && <p className="field-msg bad" dir="auto">⚠ הניסיון האחרון נכשל: {account.syncError}</p>}
        </section>
      </div>
    );
  }

  const live = p.quoteAt !== null && Date.now() - p.quoteAt < LIVE_MS;
  return (
    <div className="stack">
      <section className="wallet">
        <div className="tile-label">שווי התיק עכשיו</div>
        <div className={`wallet-value num${p.total < 0 ? " negative" : ""}`}>{cash(p.total)}</div>
        {p.dayChange !== null && (
          <span className={`chip-soft day${tone(p.dayChange)}`}>
            {arrow(p.dayChange)} <span className="num">{signed(p.dayChange)}</span>{p.dayPct !== null && <> (<span className="num">{signedPct(p.dayPct)}</span>)</>} {live ? "היום" : "ביום המסחר האחרון"}
          </span>
        )}
        <div className="wallet-cap muted pf-status">
          <span className={live ? "live live-live" : "live"}><span aria-hidden>●</span> {live ? "מחירים חיים" : "השוק סגור"}</span>
          {p.quoteAt !== null && <span>מחיר אחרון: {israelClock(p.quoteAt)} ({relativeHe(p.quoteAt)})</span>}
        </div>
      </section>

      <section className="cash-stats">
        <div className="tile">
          <div className="tile-label">מושקע בניירות</div>
          <div className="tile-value num">{cash(p.invested)}</div>
          <div className="delta muted">{p.holdings.length === 1 ? "נייר אחד" : `${p.holdings.length} ניירות`}</div>
        </div>
        <div className="tile">
          <div className="tile-label">מזומן</div>
          <div className="tile-value num">{account?.cash === null || account?.cash === undefined ? "—" : cash(p.cash)}</div>
          <div className="delta muted">{todayTrades.length ? "כולל עסקאות היום" : account?.reportDate ? `לפי IBKR, סוף יום ${longDay(account.reportDate)}` : "לא התקבל מ-IBKR"}</div>
        </div>
        <div className="tile">
          <div className="tile-label">רווח / הפסד לא ממומש</div>
          <div className={`tile-value num pf${tone(p.pnl)}`}>{p.pnl === null ? "—" : signed(p.pnl)}</div>
          <div className="delta muted">{p.pnlPct === null ? "מול מחיר הקנייה" : <><span className="num">{signedPct(p.pnlPct)}</span> מול מחיר הקנייה</>}</div>
        </div>
      </section>

      {market && market.indices.length > 0 && (
        <section>
          <h2 className="section-title">המדדים בארה״ב</h2>
          <div className="indices">
            {market.indices.map((ix) => {
              const d = ix.prevClose ? ix.price / ix.prevClose - 1 : null;
              return (
                <div className="tile index-tile" key={ix.symbol}>
                  <div className="tile-label"><bdi>{ix.name}</bdi></div>
                  <div className="tile-value num">{ix.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                  <div className={`delta num pf${tone(d)}`}>{d === null || !ix.prevClose ? "—" : <>{arrow(d)} {signedPct(d)} <span className="muted">({(ix.price - ix.prevClose > 0 ? "+" : "−") + Math.abs(ix.price - ix.prevClose).toLocaleString("en-US", { maximumFractionDigits: 2 })})</span></>}</div>
                  <IndexLine points={ix.points} base={ix.prevClose} down={d !== null && d < 0} />
                </div>
              );
            })}
          </div>
          {market.indices[0].at !== null && <p className="muted small indices-cap">שינוי מול הסגירה הקודמת, מעודכן {relativeHe(market.indices[0].at)}</p>}
        </section>
      )}

      <section className="card table-wrap">
        <table className="holdings">
          <thead>
            <tr><th>נייר</th><th>כמות</th><th>מחיר</th><th>היום</th><th>רווח היום</th><th>שווי</th><th>רווח / הפסד</th><th>משקל</th></tr>
          </thead>
          <tbody>
            {p.holdings.map((h) => (
              <tr key={h.conid} className={onOpen ? "row-link" : undefined} onClick={onOpen ? () => onOpen(h.conid) : undefined}>
                <td className="pf-name">{onOpen ? <button className="link" dir="ltr" onClick={(e) => { e.stopPropagation(); onOpen(h.conid); }} aria-label={`פתיחת העמוד של ${h.symbol}`}><strong>{h.symbol}</strong></button> : <strong dir="ltr">{h.symbol}</strong>}<small dir="ltr">{h.description}</small></td>
                <td className="num">{qty(h.quantity)}</td>
                <td className="num" title={h.quoted ? undefined : "מחיר הסגירה האחרון מ-IBKR (אין מחיר חי לנייר הזה)"}>{h.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{h.quoted ? "" : " *"}</td>
                <td className={`num pf${tone(h.dayPct)}`}>{h.dayPct === null ? "—" : signedPct(h.dayPct)}</td>
                <td className={`num pf${tone(h.dayChange)}`}>{h.dayChange === null ? "—" : signed(h.dayChange)}</td>
                <td className="num"><strong>{cash(h.value)}</strong></td>
                <td className={`num pf${tone(h.pnl)}`}>{h.pnl === null ? "—" : <>{signed(h.pnl)}{h.pnlPct !== null && <small> {signedPct(h.pnlPct)}</small>}</>}</td>
                <td className="num">{pct(h.weight)}</td>
              </tr>
            ))}
            {!p.holdings.length && <tr><td colSpan={8} className="muted empty">אין אחזקות פתוחות.</td></tr>}
          </tbody>
        </table>
      </section>

      <ValueHistory base={base} load={loadDaily} />

      {market && market.news.length > 0 && (
        <section className="card">
          <h2>חדשות השוק</h2>
          <ul className="news">
            {market.news.map((x) => (
              <li key={x.url}>
                <a href={x.url} target="_blank" rel="noopener noreferrer" dir="ltr">{x.headline}</a>
                <small className="muted">{x.source}{x.at ? ` · ${relativeHe(x.at)}` : ""}</small>
              </li>
            ))}
          </ul>
        </section>
      )}

      {todayTrades.length > 0 && (
        <section className="card">
          <h2>עסקאות היום</h2>
          <ul className="trades">
            {todayTrades.map((t) => (
              <li key={t.execId}>
                <span className={`chip-soft day${t.quantity < 0 ? " down" : " up"}`}>{t.quantity < 0 ? "מכירה" : "קנייה"}</span>
                <bdi className="sym">{t.symbol}</bdi>
                <span className="num">{qty(Math.abs(t.quantity))} × {cash(t.price)}</span>
                {t.tradeTime && <span className="muted small">{t.tradeTime.slice(0, 5)} שעון ניו יורק</span>}
              </li>
            ))}
          </ul>
          <p className="muted small">כבר נכללות באחזקות ובמזומן למעלה. מחר בבוקר הדוח היומי של IBKR יחליף אותן.</p>
        </section>
      )}

      <p className="note small">
        לחיצה על נייר פותחת את העמוד שלו. האחזקות והמזומן מגיעים מ-IBKR פעם ביום{account?.reportDate ? ` (מעודכן לסוף יום ${longDay(account.reportDate)})` : ""}, ועסקאות של היום נוספות עליהן תוך כמה דקות.
        המחירים מתעדכנים כל 2 דקות בשעות המסחר בארה״ב ממקור מחירים ציבורי, ועשויים להיות שונים מעט ממה שמוצג ב-IBKR.
        {p.unquoted > 0 && " * נייר בלי מחיר חי מוצג לפי מחיר הסגירה האחרון."}
        {" "}תצוגה בלבד, אי אפשר לבצע מכאן פעולות.
      </p>
      {account?.syncError && <p className="alert alert-error" dir="auto">⚠ הסנכרון האחרון מול IBKR נכשל, מוצגות האחזקות האחרונות שהתקבלו: {account.syncError}</p>}
      {account?.quoteError && <p className="alert alert-error" dir="auto">⚠ עדכון המחירים האחרון נכשל: {account.quoteError}</p>}
    </div>
  );
}

// The index's day so far, against the previous close (dashed). Drawn left to right in time.
function IndexLine({ points, base, down }: { points: number[]; base: number | null; down: boolean }) {
  if (points.length < 2) return null;
  const W = 200, H = 44, pad = 3;
  const lo = Math.min(...points, base ?? Infinity), hi = Math.max(...points, base ?? -Infinity), span = hi - lo || 1;
  const y = (v: number) => pad + (1 - (v - lo) / span) * (H - 2 * pad);
  const d = points.map((v, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return (
    <svg className={`index-line${down ? " down" : ""}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden style={{ direction: "ltr" }}>
      {base !== null && <line className="price-ref" x1={0} x2={W} y1={y(base)} y2={y(base)} />}
      <path d={d} />
    </svg>
  );
}
