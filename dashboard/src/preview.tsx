// Dev-only: renders the analysis and overview pages with SYNTHETIC leads, so layout and charts can be
// checked without signing in. Nothing here touches Supabase. Open /preview.html under `npm run dev`.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { buildDaily, normalizeLead, type Lead } from "./lib/data";
import { resolveRange, todayPT, addDays, RANGES, type RangeKey } from "./lib/time";
import { Analytics } from "./pages/Analytics";
import { Overview } from "./pages/Overview";
import { Cash } from "./pages/Cash";
import { Sites } from "./pages/Sites";
import { Leads } from "./pages/Leads";
import { Portfolio, type PfTab } from "./pages/Portfolio";
import { Stock } from "./pages/Stock";
import { portfolio } from "./lib/portfolio";
import type { Account, Position } from "./lib/portfolio";
import { LeapClock } from "./components/LeapClock";
import { setDisplayCurrency } from "./lib/format";
import type { Withdrawal } from "./lib/data";

// Synthetic withdrawals for the cash box preview (not the real figures).
const WITHDRAWALS: Withdrawal[] = [
  { id: 3, on: addDays(todayPT(), -9), amount: 350, note: "העברה לבנק", createdBy: "admin@example.com" },
  { id: 2, on: addDays(todayPT(), -40), amount: 520.5, note: "משיכה חודשית", createdBy: "admin@example.com" },
  { id: 1, on: addDays(todayPT(), -75), amount: 300, note: "", createdBy: "partner@example.com" },
];

// Synthetic holdings for the portfolio preview (invented quantities and prices).
const pos = (symbol: string, description: string, quantity: number, cost: number, last: number | null, prev: number, mins = 1): Position => ({
  conid: symbol, symbol, description, assetClass: "STK", currency: "USD", quantity, multiplier: 1, costBasis: cost * quantity,
  closePrice: prev, fxToBase: 1, lastPrice: last, prevClose: prev, quoteAt: last === null ? null : Date.now() - mins * 60e3,
});
const POSITIONS: Position[] = [
  pos("VOO", "VANGUARD S&P 500 ETF", 42, 512.4, 598.12, 594.3), pos("NVDA", "NVIDIA CORP", 60, 118.75, 171.4, 174.92),
  pos("MSFT", "MICROSOFT CORP", 18, 402.1, 468.55, 465.2), pos("BRK B", "BERKSHIRE HATHAWAY INC-CL B", 25, 441, 492.3, 490.85),
  pos("PLTR", "PALANTIR TECHNOLOGIES INC-A", 120, 96.4, 88.15, 90.02), pos("TEVA", "TEVA PHARMACEUTICAL-SP ADR", 300, 17.2, null, 21.34),
];
const ACCOUNT: Account = { base: "USD", cash: 4312.77, navReported: null, reportDate: addDays(todayPT(), -1), syncedAt: Date.now() - 6 * 3600e3, syncError: null, quoteError: null };

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = <T,>(xs: T[], w?: number[]) => {
  if (!w) return xs[Math.floor(rnd() * xs.length)];
  const s = w.reduce((a, b) => a + b, 0); let r = rnd() * s;
  for (let i = 0; i < xs.length; i++) { r -= w[i]; if (r <= 0) return xs[i]; }
  return xs[xs.length - 1];
};
const SITES = ["jackson", "el-paso", "spokane", "victorville", "anaheim", "alexandria", "denver", "miami", "tulsa", "reno"];
const STATES = ["TX", "CA", "MS", "FL", "WA", "VA", "OK", "NV", "CO", "AL", "GA", "OH"];
const PAGES = ["/", "/get-a-loan/", "/instant-cash-guide/", "/rates-fees/", "/blog/what-a-300-loan-costs/"];

function synth(): Lead[] {
  const today = todayPT();
  const out: Lead[] = [];
  for (let i = 0; i < 2200; i++) {
    const day = addDays(today, -Math.floor(rnd() * 95));
    const hourPt = pick([...Array(24).keys()], [2, 1, 1, 1, 1, 2, 4, 6, 7, 7, 6, 5, 5, 5, 6, 6, 7, 8, 9, 10, 9, 8, 6, 4]);
    const ts = Date.parse(`${day}T${String(hourPt).padStart(2, "0")}:${String(Math.floor(rnd() * 60)).padStart(2, "0")}:00-07:00`);
    const rejected = rnd() < 0.03;
    const cpa = !rejected && rnd() < 0.015, converted = cpa && rnd() < 0.4;
    const payout = rejected || (cpa && !converted) ? 0 : Math.round(Math.exp(Math.log(0.6) + 1.1 * (rnd() + rnd() + rnd() - 1.5)) * 20) / 20;
    out.push(normalizeLead({
      lead_id: String(1e9 + i), domain: `${pick(SITES, [9, 7, 6, 5, 4, 3, 3, 2, 2, 1])}.snaploans.cash`, page: rnd() < 0.7 ? pick(PAGES) : null,
      state: pick(STATES, [9, 8, 5, 5, 4, 3, 3, 2, 2, 2, 2, 1]), status: rejected ? "rejected" : cpa ? "cpa" : "accepted", payout,
      cpa_at: cpa ? new Date(ts).toISOString() : null, paid_at: converted ? new Date(ts + (1 + rnd() * 70) * 3600e3).toISOString() : null,
      announced_at: new Date(ts).toISOString(), pay_model: "",
      source: rnd() < 0.5 ? "leap-sync" : "xhr", client_ts: new Date(ts).toISOString(), received_at: new Date(ts).toISOString(),
      loan_range: rnd() < 0.6 ? pick(["100;500", "500;1000", "1000;2500", "2500;5000"]) : null, loan_amount: null,
    }));
  }
  return out.sort((a, b) => b.ts - a.ts);
}

const leads = synth();
function Preview() {
  const [key, setKey] = useState<RangeKey>("90d");
  const today = todayPT();
  const days = buildDaily([], leads, today);
  const range = resolveRange(key, days[0].day, today);
  const page = new URLSearchParams(location.search).get("page");
  // ?cur=ils previews the shekel display with a fixed example rate.
  setDisplayCurrency(new URLSearchParams(location.search).get("cur") === "ils" ? "ILS" : "USD", 3.31);
  if (page === "portfolio" || page === "portfolio-empty" || page === "stock") {
    const nvda = portfolio(POSITIONS, ACCOUNT).holdings.find((h) => h.symbol === "NVDA")!;
    // A synthetic random walk ending at the holding's price, so the stock page can be checked offline.
    const fakeChart = async () => {
      let v = 120; const pts = Array.from({ length: 250 }, (_, i) => ({ t: Date.now() - (250 - i) * 86400e3, c: (v = Math.max(60, v + (rnd() - 0.46) * 5)) }));
      const k = 171.4 / pts[pts.length - 1].c;
      return { points: pts.map((p) => ({ t: p.t, c: p.c * k })), meta: { name: "NVIDIA Corporation", currency: "USD", price: 171.4, prevClose: 174.92, dayHigh: 175.3, dayLow: 170.05, high52: 212.19, low52: 86.62, volume: 143_200_000 } };
    };
    return (
      <div className="app">
        <header className="topbar">
          <div className="segmented world"><button className="seg">Snap Loans</button><button className="seg active">התיק</button></div>
          <span className="spacer" /><button className="icon-btn menu-btn">⚙</button></header>
        <p className="alert alert-info" style={{ margin: "12px 0" }}>תצוגה מקדימה של התיק עם נתונים סינתטיים בלבד.</p>
        {page === "stock" ? <Stock holding={nvda} account={ACCOUNT} onBack={() => {}} load={fakeChart} loadSummary={async () => ({ at: Date.now() - 9 * 3600e3,
          price: "דוגמה סינתטית: ביום המסחר האחרון ירדה המניה ב-2.0% ל-$171.40. בחודש האחרון היא עלתה ב-6.3%, והיא נמצאת כ-19% מתחת לשיא 52 השבועות.",
          news: "דוגמה סינתטית: החברה דיווחה על הכנסות שיא ממרכזי נתונים. במקביל נבחנים כללי הייצוא החדשים והשפעתם על האספקה.",
          earnings: "דוגמה סינתטית: הדוח הבא צפוי בעוד כשבעה שבועות, אחרי סגירת המסחר. התחזית לרווח למניה היא $1.42." })} loadInfo={async () => ({
          profile: { name: "NVIDIA Corporation", industry: "Semiconductors", exchange: "NASDAQ NMS - GLOBAL MARKET", country: "US", ipo: "1999-01-22", marketCap: 4.18e12 },
          metrics: { pe: 38.2, eps: 4.49, beta: 1.93, dividendYield: 0.02, revenueGrowth: 61.4, netMargin: 55.8 },
          analysts: { period: addDays(todayPT(), -2), strongBuy: 21, buy: 37, hold: 11, sell: 1, strongSell: 1 },
          earnings: { date: addDays(todayPT(), 48), hour: "amc", epsEstimate: 1.42, revenueEstimate: 5.4e10 },
          reports: [
            { year: 2027, quarter: 3, period: "2026-10-31", date: addDays(todayPT(), -17), hour: "amc", epsActual: 1.31, epsEstimate: 1.25, revenueActual: 5.1e10, revenueEstimate: 4.96e10, move: -0.031 },
            { year: 2027, quarter: 2, period: "2026-07-31", date: null, hour: "", epsActual: 1.05, epsEstimate: 1.01, revenueActual: null, revenueEstimate: null, move: null },
            { year: 2027, quarter: 1, period: "2026-04-30", date: null, hour: "", epsActual: 0.81, epsEstimate: 0.85, revenueActual: null, revenueEstimate: null, move: null },
            { year: 2026, quarter: 4, period: "2026-01-31", date: null, hour: "", epsActual: 0.89, epsEstimate: 0.84, revenueActual: null, revenueEstimate: null, move: null },
          ],
          news: [
            { headline: "Example headline: chipmaker reports record data-center revenue (synthetic)", source: "Example Wire", url: "https://example.com/1", image: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%20100%22%3E%3Crect%20width%3D%22160%22%20height%3D%22100%22%20fill%3D%22%233b6fd8%22%2F%3E%3Ccircle%20cx%3D%22110%22%20cy%3D%2240%22%20r%3D%2222%22%20fill%3D%22%23fff%22%20opacity%3D%22.5%22%2F%3E%3C%2Fsvg%3E", at: Date.now() - 2 * 3600e3 },
            { headline: "Example headline: analysts weigh export rules and next-generation supply (synthetic)", source: "Example Daily", url: "https://example.com/2", at: Date.now() - 26 * 3600e3 },
          ],
        })} />
          : page === "portfolio" ? <Portfolio positions={POSITIONS} account={ACCOUNT} onOpen={() => {}}
            section={(new URLSearchParams(location.search).get("tab") ?? "home") as PfTab}
            loadSparks={async () => Object.fromEntries(POSITIONS.map((p, j) => { let v = 100; const w = Array.from({ length: 21 }, (_, i) => ({ t: Date.now() - (21 - i) * 86400e3, c: (v = v * (1 + Math.sin(i / 3 + j) * 0.012 + (j % 2 ? -0.004 : 0.006))) })); const k = (p.lastPrice ?? p.closePrice ?? 100) / v; return [p.symbol, w.map((x) => ({ t: x.t, c: x.c * k }))]; }))}
            loadCashTx={async () => [
              { id: "d1", day: addDays(todayPT(), -100), type: "Deposits/Withdrawals", currency: "ILS", amount: 6700, amountBase: 2243.83, symbol: null, description: null },
              { id: "d2", day: addDays(todayPT(), -40), type: "Deposits/Withdrawals", currency: "ILS", amount: 6400, amountBase: 2064.83, symbol: null, description: null },
              { id: "v1", day: addDays(todayPT(), -3), type: "Dividends", currency: "USD", amount: 4.93, amountBase: 4.93, symbol: "MSFT", description: null },
              { id: "w1", day: addDays(todayPT(), -3), type: "Withholding Tax", currency: "USD", amount: -1.23, amountBase: -1.23, symbol: "MSFT", description: null },
            ]}
            loadDaily={async () => Array.from({ length: 120 }, (_, i) => ({ day: addDays(todayPT(), i - 120), nav: 2000 + i * 40 + Math.sin(i / 6) * 150, spx: 6500 + i * 3 + Math.sin(i / 8) * 60, flow: i % 30 === 10 ? 600 : 0 }))}
            todayTrades={[{ execId: "x1", conid: "c1", symbol: "BB", description: "", assetClass: "STK", currency: "USD", multiplier: 1, quantity: -111.4, price: 10.65, netCash: 1183.9, tradeDate: todayPT(), tradeTime: "09:30:18" }]}
            market={{
            indices: [
              { symbol: "^GSPC", name: "S&P 500", price: 6841.27, prevClose: 6802.1, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 6800 + Math.sin(i / 5) * 12 + i * 1) },
              { symbol: "^IXIC", name: "Nasdaq", price: 22310.45, prevClose: 22398.9, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 22400 + Math.sin(i / 5) * 40 + i * -2.2) },
              { symbol: "^DJI", name: "Dow Jones", price: 47120.6, prevClose: 47005.33, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 47000 + Math.sin(i / 5) * 60 + i * 3) },
              { symbol: "TA35.TA", name: "ת\"א 35", group: "il", price: 4190.95, prevClose: 4192.92, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 4192.92 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000012)) },
              { symbol: "TA90.TA", name: "ת\"א 90", group: "il", price: 3890.68, prevClose: 3889.56, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 3889.56 * (1 + Math.sin(i / 5) * 0.003 + i * 0.000007)) },
              { symbol: "^TA125.TA", name: "ת\"א 125", group: "il", price: 4120.55, prevClose: 4120.75, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 4120.75 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000001)) },
              { symbol: "GC=F", name: "זהב", group: "metal", price: 3783.3, prevClose: 3770.9, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 3770.9 * (1 + Math.sin(i / 5) * 0.003 + i * 0.000082)) },
              { symbol: "SI=F", name: "כסף", group: "metal", price: 46.12, prevClose: 46.38, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 46.38 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000140)) },
              { symbol: "HG=F", name: "נחושת", group: "metal", price: 5.6555, prevClose: 5.6955, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 5.6955 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000176)) },
              { symbol: "PL=F", name: "פלטינה", group: "metal", price: 1349.6, prevClose: 1353.3, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 1353.3 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000068)) },
              { symbol: "ILS=X", name: "דולר / שקל", group: "fx", price: 3.2774, prevClose: 3.2548, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 3.2548 * (1 + Math.sin(i / 5) * 0.003 + i * 0.000174)) },
              { symbol: "EURILS=X", name: "יורו / שקל", group: "fx", price: 3.5526, prevClose: 3.5175, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 3.5175 * (1 + Math.sin(i / 5) * 0.003 + i * 0.000249)) },
              { symbol: "BTC-USD", name: "ביטקוין", group: "crypto", price: 43869.96, prevClose: 45419.41, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 45419.41 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000853)) },
              { symbol: "ETH-USD", name: "את'ריום", group: "crypto", price: 1395.84, prevClose: 1413.1, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 1413.1 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000305)) },
              { symbol: "XRP-USD", name: "XRP", group: "crypto", price: 0.7398, prevClose: 0.7343, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 0.7343 * (1 + Math.sin(i / 5) * 0.003 + i * 0.000187)) },
              { symbol: "SOL-USD", name: "סולנה", group: "crypto", price: 56.69, prevClose: 57.58, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 57.58 * (1 + Math.sin(i / 5) * 0.003 + i * -0.000386)) },
              { symbol: "BNB-USD", name: "BNB", group: "crypto", price: 433.67, prevClose: 428.9, at: Date.now() - 4 * 60e3, points: Array.from({ length: 40 }, (_, i) => 428.9 * (1 + Math.sin(i / 5) * 0.003 + i * 0.000278)) },
            ],
            news: [
              { headline: "Example headline: stocks edge higher ahead of jobs report (synthetic)", source: "Example Wire", url: "https://example.com/m1", image: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%20100%22%3E%3Crect%20width%3D%22160%22%20height%3D%22100%22%20fill%3D%22%232f9e6b%22%2F%3E%3Ccircle%20cx%3D%22110%22%20cy%3D%2240%22%20r%3D%2222%22%20fill%3D%22%23fff%22%20opacity%3D%22.5%22%2F%3E%3C%2Fsvg%3E", at: Date.now() - 40 * 60e3 },
              { headline: "Example headline: treasury yields slip as traders weigh rate path (synthetic)", source: "Example Daily", url: "https://example.com/m2", at: Date.now() - 3 * 3600e3 },
              { headline: "Example headline: oil climbs as supply talks stall (synthetic)", source: "Example Post", url: "https://example.com/m3", image: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%2090%22%3E%3Crect%20width%3D%22160%22%20height%3D%2290%22%20fill%3D%22%23b0662f%22%2F%3E%3Ccircle%20cx%3D%22110%22%20cy%3D%2238%22%20r%3D%2220%22%20fill%3D%22%23fff%22%20opacity%3D%22.45%22%2F%3E%3C%2Fsvg%3E", at: Date.now() - 5 * 3600e3 },
              { headline: "Example headline: chip stocks lead a broad rally on the Nasdaq (synthetic)", source: "Example Times", url: "https://example.com/m4", image: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%2090%22%3E%3Crect%20width%3D%22160%22%20height%3D%2290%22%20fill%3D%22%236b4fd8%22%2F%3E%3Ccircle%20cx%3D%22110%22%20cy%3D%2238%22%20r%3D%2220%22%20fill%3D%22%23fff%22%20opacity%3D%22.45%22%2F%3E%3C%2Fsvg%3E", at: Date.now() - 7 * 3600e3 },
              { headline: "Example headline: dollar steadies before central-bank week (synthetic)", source: "Example Wire", url: "https://example.com/m5", image: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%2090%22%3E%3Crect%20width%3D%22160%22%20height%3D%2290%22%20fill%3D%22%232a8aa8%22%2F%3E%3Ccircle%20cx%3D%22110%22%20cy%3D%2238%22%20r%3D%2220%22%20fill%3D%22%23fff%22%20opacity%3D%22.45%22%2F%3E%3C%2Fsvg%3E", at: Date.now() - 9 * 3600e3 },
            ],
          }} /> : <Portfolio positions={[]} account={null} />}
      </div>
    );
  }
  if (page === "cash" || page === "cash-viewer") {
    return (
      <div className="app">
        <p className="alert alert-info" style={{ margin: "12px 0" }}>תצוגה מקדימה של הקופה עם נתונים סינתטיים בלבד.</p>
        <Cash days={days} withdrawals={WITHDRAWALS} onChanged={async () => {}} canEdit={page === "cash"} />
      </div>
    );
  }
  return (
    <div className="app">
      <header className="topbar"><div className="segmented world"><button className="seg active">Snap Loans</button><button className="seg">התיק</button></div>
        <nav className="tabs">{["סקירה", "ניתוח", "אתרים", "לידים", "קופה"].map((t, i) => <button key={t} className={i === 0 ? "tab active" : "tab"}>{t}</button>)}</nav>
        <span className="spacer" /><span className="live live-live"><span aria-hidden>●</span> חי</span><LeapClock />
        <button className="icon-btn menu-btn">⚙</button>
        {/* static replica of the app's settings panel, to check its layout on a phone */}
        <div className="tools open">
          <div className="segmented"><button className="seg active">$ דולר</button><button className="seg">₪ שקל</button></div>
          <span className="muted fx-rate">$1 = ₪3.310</span>
          <button className="small push-on">🔔 התראות פעילות</button>
          <button className="icon-btn">🔊</button>
          <button className="link small">בדיקת התראה</button>
          <span className="muted small">עודכן לפני 2 דק׳</span>
          <button className="icon-btn">⟳</button>
          <span className="muted small email" dir="ltr">snapcash198@example.com · צפייה</span>
          <button className="link small">יציאה</button>
        </div></header>
      <p className="alert alert-info" style={{ margin: "12px 0" }}>תצוגה מקדימה עם נתונים סינתטיים בלבד (פיתוח). אלה לא הנתונים האמיתיים.</p>
      <div className="rangebar">{RANGES.map((r) => <button key={r.key} className={key === r.key ? "seg active" : "seg"} onClick={() => setKey(r.key)}>{r.label}</button>)}</div>
      {page === "sites" ? <Sites leads={leads} cover={days[0].day} range={range} today={today} onSite={() => {}} />
        : page === "overview" ? <Overview leads={leads} days={days} cover={days[0].day} range={range} onSite={() => {}} />
        : page === "leads" ? <Leads leads={leads} cover={days[0].day} range={range} site="" setSite={() => {}} />
        : (<>
          <Analytics leads={leads} days={days} cover={days[0].day} range={range} />
          <h2 style={{ marginTop: 32 }}>סקירה</h2>
          <Overview leads={leads} days={days} cover={days[0].day} range={range} onSite={() => {}} />
        </>)}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Preview /></StrictMode>);
