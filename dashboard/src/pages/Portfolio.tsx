import { portfolio, type Account, type Position } from "../lib/portfolio";
import { money, pct } from "../lib/format";
import { longDay, relativeHe } from "../lib/time";

const LIVE_MS = 6 * 60e3;   // quotes arrive every 2 minutes while the US market is open
const israelClock = (ts: number) =>
  new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));
const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });

// The $ / ₪ switch works on dollar amounts; an account in another base currency is shown as it is.
export const moneyIn = (base: string) => (n: number) => base === "USD" ? money(n)
  : new Intl.NumberFormat("en-US", { style: "currency", currency: base, maximumFractionDigits: 2 }).format(n).replace("-", "−");

// The owners' IBKR portfolio, read-only. Holdings come from IBKR once a day; prices move during US market hours.
export function Portfolio({ positions, account, onOpen }: { positions: Position[]; account: Account | null; onOpen?: (conid: string) => void }) {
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
          <div className="delta muted">{account?.reportDate ? `לפי IBKR, סוף יום ${longDay(account.reportDate)}` : "לא התקבל מ-IBKR"}</div>
        </div>
        <div className="tile">
          <div className="tile-label">רווח / הפסד לא ממומש</div>
          <div className={`tile-value num pf${tone(p.pnl)}`}>{p.pnl === null ? "—" : signed(p.pnl)}</div>
          <div className="delta muted">{p.pnlPct === null ? "מול מחיר הקנייה" : <><span className="num">{signedPct(p.pnlPct)}</span> מול מחיר הקנייה</>}</div>
        </div>
      </section>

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

      <p className="note small">
        לחיצה על נייר פותחת את העמוד שלו. האחזקות והמזומן מגיעים מ-IBKR פעם ביום{account?.reportDate ? ` (מעודכן לסוף יום ${longDay(account.reportDate)})` : ""}, לכן קנייה או מכירה מופיעה כאן למחרת.
        המחירים מתעדכנים כל 2 דקות בשעות המסחר בארה״ב ממקור מחירים ציבורי, ועשויים להיות שונים מעט ממה שמוצג ב-IBKR.
        {p.unquoted > 0 && " * נייר בלי מחיר חי מוצג לפי מחיר הסגירה האחרון."}
        {" "}תצוגה בלבד, אי אפשר לבצע מכאן פעולות.
      </p>
      {account?.syncError && <p className="alert alert-error" dir="auto">⚠ הסנכרון האחרון מול IBKR נכשל, מוצגות האחזקות האחרונות שהתקבלו: {account.syncError}</p>}
      {account?.quoteError && <p className="alert alert-error" dir="auto">⚠ עדכון המחירים האחרון נכשל: {account.quoteError}</p>}
    </div>
  );
}
