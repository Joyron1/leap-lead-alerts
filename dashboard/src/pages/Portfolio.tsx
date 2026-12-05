import { useEffect, useState } from "react";
import { isDeposit, portfolio, realReturn, type Account, type CashTx, type Position, type Trade } from "../lib/portfolio";
import { fetchCashTx, fetchDaily, fetchSparks, type DailyValue, type Market, type Sparks } from "../lib/api";
import { HoldingCards } from "../components/HoldingCards";
import { PriceChart } from "./Stock";
import { money, pct } from "../lib/format";
import { longDay, relativeHe } from "../lib/time";
import { NewsList } from "../components/NewsList";

// The groups of the "מדדים" tab, in page order (the group key comes from ibkr-sync's INDICES).
const MARKET_GROUPS = [
  { key: "us", title: "מדדים בארה״ב", prefix: "" }, { key: "il", title: "מדדי תל אביב", prefix: "" },
  { key: "metal", title: "מתכות (דולר)", prefix: "$" }, { key: "fx", title: "מטבעות", prefix: "₪" }, { key: "crypto", title: "קריפטו (דולר)", prefix: "$" },
];
// Two decimals for a market's daily move, so a quiet day reads +0.03%, not +0%.
const marketPct = (d: number) => (d > 0 ? "+" : d < 0 ? "−" : "") + Math.abs(d * 100).toFixed(2) + "%";
// Exchange rates need 4 decimals, small coins more, everything else 2.
function marketNum(v: number, group: string) {
  const d = group === "fx" ? 4 : v !== 0 && Math.abs(v) < 1 ? 4 : v >= 10000 && group === "crypto" ? 0 : 2;
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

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

// The portfolio world's sections (the bar at the bottom on a phone, at the top on a computer).
export const PF_TABS = [
  { key: "home", label: "התיק" },
  { key: "trades", label: "עסקאות" },
  { key: "news", label: "חדשות" },
  { key: "analytics", label: "אנליטיקס" },
  { key: "indices", label: "מדדים" },
] as const;
export type PfTab = (typeof PF_TABS)[number]["key"];

const txLabel = (type: string) => /deposit|withdraw/i.test(type) ? "הפקדה / משיכה" : /withholding/i.test(type) ? "מס במקור" : /dividend/i.test(type) ? "דיבידנד"
  : /interest/i.test(type) ? "ריבית" : /fee|commission/i.test(type) ? "עמלה" : type;

// The owners' IBKR portfolio, read-only. Holdings come from IBKR once a day; prices move during US market hours.
export function Portfolio({ section = "home", positions, account, onOpen, market, todayTrades = [], loadDaily = fetchDaily, loadSparks = fetchSparks, loadCashTx = fetchCashTx }: {
  section?: PfTab; positions: Position[]; account: Account | null; onOpen?: (conid: string) => void; market?: Market | null; todayTrades?: Trade[];
  loadDaily?: () => Promise<DailyValue[]>; loadSparks?: () => Promise<Sparks>; loadCashTx?: () => Promise<CashTx[]>;
}) {
  const p = portfolio(positions, account);
  const base = account?.base ?? "USD";
  const cash = moneyIn(base);
  const signed = (n: number) => (n > 0 ? "+" : "") + cash(n);
  const signedPct = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + pct(Math.abs(n));
  const tone = (n: number | null) => (n === null || n === 0 ? "" : n > 0 ? " up" : " down");
  const arrow = (n: number) => (n > 0 ? "▲" : n < 0 ? "▼" : "•");

  const [sparks, setSparks] = useState<Sparks | null>(null);
  const symbols = p.holdings.map((h) => h.symbol).sort().join(",");
  useEffect(() => {
    if (section !== "home" || !symbols) return;
    let on = true;
    loadSparks().then((s) => { if (on) setSparks(s); }).catch(() => { if (on) setSparks({}); });
    return () => { on = false; };
  }, [section, symbols, loadSparks]);
  const [tx, setTx] = useState<CashTx[] | null>(null);
  useEffect(() => {
    if (section !== "trades" && section !== "analytics") return;
    let on = true;
    loadCashTx().then((t) => { if (on) setTx(t); }).catch(() => { if (on) setTx([]); });
    return () => { on = false; };
  }, [section, loadCashTx]);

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
  const errors = <>
    {account?.syncError && <p className="alert alert-error" dir="auto">⚠ הסנכרון האחרון מול IBKR נכשל, מוצגות האחזקות האחרונות שהתקבלו: {account.syncError}</p>}
    {account?.quoteError && <p className="alert alert-error" dir="auto">⚠ עדכון המחירים האחרון נכשל: {account.quoteError}</p>}
  </>;

  if (section === "indices") {
    return (
      <div className="stack">
        {market && market.indices.length > 0 ? <>
          {MARKET_GROUPS.map((g) => {
            const list = market.indices.filter((ix) => (ix.group ?? "us") === g.key);
            if (!list.length) return null;
            return (
              <section key={g.key} className="market-group">
                <h2 className="section-title">{g.title}</h2>
                <div className="indices">
                  {list.map((ix) => {
                    const d = ix.prevClose ? ix.price / ix.prevClose - 1 : null;
                    const fmt = (v: number) => marketNum(v, g.key);
                    return (
                      <div className="tile index-tile" key={ix.symbol}>
                        <div className="tile-label"><bdi>{ix.name}</bdi></div>
                        <div className="tile-value num" dir="ltr">{g.prefix}{fmt(ix.price)}</div>
                        <div className={`delta num pf${tone(d)}`}>{d === null || !ix.prevClose ? "—" : <>{arrow(d)} {marketPct(d)} <span className="muted">({(ix.price - ix.prevClose > 0 ? "+" : "−") + fmt(Math.abs(ix.price - ix.prevClose))})</span></>}</div>
                        <IndexLine points={ix.points} base={ix.prevClose} down={d !== null && d < 0} />
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
          <p className="muted small indices-cap">שינוי מול הסגירה הקודמת (בקריפטו: מול חצות UTC). המתכות הן חוזי העתיד הקרובים, בדולר. המחירים מ-Yahoo ועשויים להתעכב בכמה דקות. מתעדכן כל 2 דקות כשהעמוד פתוח.</p>
        </> : <section className="card"><p className="muted">{market ? "המדדים לא התקבלו כרגע." : "טוען את המדדים…"}</p></section>}
      </div>
    );
  }

  if (section === "news") {
    return (
      <div className="stack">
        <section className="card">
          <h2>חדשות השוק</h2>
          {market && market.news.length > 0 ? (
            <NewsList items={market.news} />
          ) : <p className="muted">{market ? "אין כרגע כותרות." : "טוען…"}</p>}
        </section>
        <p className="note small">חדשות על מניה מסוימת מופיעות בעמוד שלה: לחיצה על כרטיס בלשונית "התיק".</p>
      </div>
    );
  }

  if (section === "trades") {
    const list = (tx ?? []).slice().sort((a, b) => b.day.localeCompare(a.day));
    const sum = (f: (t: CashTx) => boolean) => Math.round(list.filter(f).reduce((s, t) => s + t.amountBase, 0) * 100) / 100;
    const deposited = sum((t) => isDeposit(t.type));
    const dividends = sum((t) => /dividend|withholding/i.test(t.type));
    return (
      <div className="stack">
        <section className="card">
          <h2>עסקאות היום</h2>
          {todayTrades.length ? <>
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
            <p className="muted small">כבר נכללות באחזקות ובמזומן. מחר בבוקר הדוח היומי של IBKR יחליף אותן.</p>
          </> : <p className="muted">לא היו עסקאות היום. עסקה מופיעה כאן תוך כמה דקות.</p>}
        </section>

        <section className="cash-stats">
          <div className="tile"><div className="tile-label">הופקד בסך הכול</div><div className="tile-value num">{tx ? cash(deposited) : "…"}</div><div className="delta muted">הפקדות פחות משיכות</div></div>
          <div className="tile"><div className="tile-label">דיבידנדים נטו</div><div className={`tile-value num pf${tone(dividends)}`}>{tx ? signed(dividends) : "…"}</div><div className="delta muted">אחרי מס במקור</div></div>
          <div className="tile"><div className="tile-label">שווי התיק היום</div><div className="tile-value num">{cash(p.total)}</div><div className="delta muted">{tx && deposited ? <>מול <span className="num">{cash(deposited)}</span> שהופקדו</> : " "}</div></div>
        </section>

        <section className="card">
          <h2>תנועות כספים</h2>
          {!tx ? <p className="muted">טוען…</p> : !list.length ? <p className="muted">אין עדיין תנועות.</p> : (
            <div className="table-wrap">
              <table className="holdings">
                <thead><tr><th>תאריך</th><th>סוג</th><th>נייר</th><th>סכום</th><th>במטבע הבסיס</th></tr></thead>
                <tbody>
                  {list.map((t) => (
                    <tr key={t.id}>
                      <td>{longDay(t.day)}</td>
                      <td>{txLabel(t.type)}</td>
                      <td dir="ltr">{t.symbol ?? "—"}</td>
                      <td className="num" dir="ltr">{t.amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} {t.currency}</td>
                      <td className={`num pf${tone(t.amountBase)}`}>{signed(t.amountBase)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small">מתוך הדוח היומי של IBKR: הפקדות ומשיכות, דיבידנדים, מס שנוכה, ריבית ועמלות. תנועה מופיעה כאן למחרת.</p>
        </section>
      </div>
    );
  }

  if (section === "analytics") {
    const byPnl = p.holdings.filter((h) => h.pnl !== null).sort((a, b) => b.pnl! - a.pnl!);
    const maxAbs = Math.max(...byPnl.map((h) => Math.abs(h.pnl!)), 1);
    const divBy = new Map<string, number>();
    for (const t of tx ?? []) if (t.symbol && /dividend|withholding/i.test(t.type)) divBy.set(t.symbol, (divBy.get(t.symbol) ?? 0) + t.amountBase);
    return (
      <div className="stack">
        <ValueHistory base={base} load={loadDaily} />
        <section className="card">
          <h2>חלוקת התיק</h2>
          <div className="alloc">
            {p.holdings.map((h) => (
              <div className="alloc-row" key={h.conid}>
                <bdi className="sym">{h.symbol}</bdi>
                <div className="alloc-bar"><span style={{ width: `${h.weight * 100}%` }} /></div>
                <span className="num">{pct(h.weight)}</span>
                <span className="num muted">{cash(h.value)}</span>
              </div>
            ))}
            {p.total > 0 && <div className="alloc-row"><span className="muted">מזומן</span><div className="alloc-bar cash"><span style={{ width: `${Math.max(0, p.cash / p.total) * 100}%` }} /></div><span className="num">{pct(Math.max(0, p.cash / p.total))}</span><span className="num muted">{cash(p.cash)}</span></div>}
          </div>
          <p className="muted small">המשקל של כל נייר מתוך הסכום המושקע בניירות. שורת המזומן היא מתוך כל שווי התיק.</p>
        </section>
        <section className="card">
          <h2>מה הרוויח ומה הפסיד</h2>
          <div className="contrib">
            {byPnl.map((h) => (
              <div className="contrib-row" key={h.conid}>
                <bdi className="sym">{h.symbol}</bdi>
                <div className="contrib-track" dir="ltr">
                  <span className={h.pnl! >= 0 ? "pos" : "neg"} style={{ width: `${(Math.abs(h.pnl!) / maxAbs) * 50}%`, [h.pnl! >= 0 ? "left" : "right"]: "50%" }} />
                </div>
                <span className={`num pf${tone(h.pnl)}`}>{signed(h.pnl!)}</span>
              </div>
            ))}
          </div>
          <p className="muted small">רווח או הפסד לא ממומש של כל נייר מול מחיר הקנייה, לפי המחיר העדכני.</p>
        </section>
        {divBy.size > 0 && (
          <section className="card">
            <h2>דיבידנדים שהתקבלו</h2>
            <ul className="trades">
              {[...divBy.entries()].sort((a, b) => b[1] - a[1]).map(([s, v]) => <li key={s}><bdi className="sym">{s}</bdi><span className="num pf up">{signed(Math.round(v * 100) / 100)}</span><span className="muted small">נטו, אחרי מס במקור</span></li>)}
            </ul>
          </section>
        )}
      </div>
    );
  }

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

      <div className="pf-head">
        <h2 className="section-title">האחזקות</h2>
      </div>
      <HoldingCards holdings={p.holdings} sparks={sparks} money={cash} onOpen={onOpen} />

      <p className="note small">
        לחיצה על כרטיס פותחת את העמוד של הנייר, עם הגרף, החדשות ולוח הדוחות. האחזקות והמזומן מגיעים מ-IBKR פעם ביום{account?.reportDate ? ` (מעודכן לסוף יום ${longDay(account.reportDate)})` : ""}, ועסקאות של היום נוספות עליהן תוך כמה דקות.
        המחירים מתעדכנים כל 2 דקות בשעות המסחר בארה״ב ממקור מחירים ציבורי, ועשויים להיות שונים מעט ממה שמוצג ב-IBKR.
        {p.unquoted > 0 && " * נייר בלי מחיר חי מוצג לפי מחיר הסגירה האחרון."}
        {" "}תצוגה בלבד, אי אפשר לבצע מכאן פעולות.
      </p>
      {errors}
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
