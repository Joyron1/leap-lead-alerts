import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { configError, supabase } from "./lib/supabase";
import { buildDaily, leadsCoverageFrom, mergeLeads, normalizeLead, type Lead, type RawLead, type StatRow, type Withdrawal } from "./lib/data";
import { fetchLeads, fetchLeadsSince, fetchMarket, fetchPortfolio, fetchStats, fetchWithdrawals, type Market } from "./lib/api";
import { portfolio, type Account, type Position, type Trade } from "./lib/portfolio";
import { chime, loadKaching, notificationsSupported, subscribeLive, systemNotify, unlockAudio, type LiveStatus } from "./lib/live";
import { disablePush, enablePush, pushState, pushSupported, refreshPush, sendTestPush, type PushState } from "./lib/push";
import { fireMarks, money, setDisplayCurrency, type Currency } from "./lib/format";
import { cachedFx, loadFx, type Fx } from "./lib/fx";
import { leapTime, longDay, RANGES, relativeHe, resolveRange, todayPT, type RangeKey } from "./lib/time";
import { Login } from "./components/Login";
import { LeapClock } from "./components/LeapClock";
import { Toasts, type Toast } from "./components/Toasts";
import { Overview } from "./pages/Overview";
import { Sites } from "./pages/Sites";
import { Leads } from "./pages/Leads";
import { Cash } from "./pages/Cash";
import { Analytics } from "./pages/Analytics";
import { Portfolio, PF_TABS, type PfTab } from "./pages/Portfolio";
import { Stock } from "./pages/Stock";

type Tab = "overview" | "analytics" | "sites" | "leads" | "cash";
type World = "snap" | "portfolio";   // the lead business, or the owners' IBKR portfolio (admins only)
export type Role = "admin" | "viewer";
const TABS: { key: Tab; label: string }[] = [
  { key: "overview", label: "סקירה" },
  { key: "analytics", label: "ניתוח" },
  { key: "sites", label: "אתרים" },
  { key: "leads", label: "לידים" },
  { key: "cash", label: "קופה" },
];
const PORTFOLIO_MS = 60_000;     // prices change every 2 minutes at most; only polled while the page is open
const REFRESH_MS = 120_000;      // safety net under the realtime stream
const RECENT_MS = 5 * 864e5;     // what that refresh re-reads: leap-sync only ever changes the last 3 Leap days
const FULL_MS = 6 * 3600e3;      // and once in a while everything, statistics included
const CATCH_UP_MS = 15 * 60e3;   // a poll that finds a lead finalized this recently still announces it
const TOAST_MS = 15_000;
const BASE_TITLE = "Snap Loans · דשבורד";

// Per-viewer conveniences only; storage can be unavailable (private mode), so never let it throw.
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};
// A lead is announced once, when lead-alert or leap-sync set announced_at: the same moment as Telegram and push.
const isAnnounced = (l: Lead) => l.announcedAt !== null;
const isPaidCpa = (l: Lead) => l.paidAt !== null && l.announcedAt !== null;

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [role, setRole] = useState<Role | null | undefined>(undefined);

  useEffect(() => {
    if (configError) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    // Keep this callback synchronous: awaiting other supabase calls inside it can deadlock the client.
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) { setRole(undefined); return; }
    let live = true;
    supabase.rpc("dashboard_role").then(({ data, error }) => {
      if (live) setRole(!error && (data === "admin" || data === "viewer") ? data : null);
    });
    return () => { live = false; };
  }, [userId]);

  if (configError) return <Screen title="הגדרה חסרה" body={configError} />;
  if (session === undefined) return <Screen title="טוען…" />;
  if (!session) return <Login />;
  if (role === undefined) return <Screen title="בודק הרשאה…" />;
  if (role === null) {
    return (
      <Screen title="אין הרשאה" body={`המשתמש ${session.user.email} מחובר, אבל לא ברשימת המורשים לדשבורד (או שהמייל עוד לא אומת).`}
        action={<button onClick={() => supabase.auth.signOut()}>יציאה</button>} />
    );
  }
  return <Dashboard email={session.user.email ?? ""} role={role} />;
}

function Dashboard({ email, role }: { email: string; role: Role }) {
  const [savedTab, setTab] = useState<Tab>(() => (store.get("tab") as Tab) || "overview");
  const tab = TABS.some((t) => t.key === savedTab) ? savedTab : "overview";
  const [savedWorld, setWorld] = useState<World>(() => (new URLSearchParams(location.search).get("world") === "portfolio" || store.get("world") === "portfolio" ? "portfolio" : "snap"));   // ?world=portfolio: a stock alert was tapped
  const world: World = role === "admin" ? savedWorld : "snap";
  const [stock, setStock] = useState<string | null>(null);   // conid of the holding whose page is open
  const [savedPfTab, setPfTab] = useState<PfTab>(() => (store.get("pfTab") as PfTab) || "home");
  const pfTab: PfTab = PF_TABS.some((t) => t.key === savedPfTab) ? savedPfTab : "home";
  const [pf, setPf] = useState<{ positions: Position[]; account: Account | null; todayTrades?: Trade[] } | null>(null);
  const [pfError, setPfError] = useState<string | null>(null);
  const [market, setMarket] = useState<Market | null>(null);
  const [rangeKey, setRangeKey] = useState<RangeKey>(() => (store.get("range") as RangeKey) || "30d");
  const [site, setSite] = useState("");
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [stats, setStats] = useState<StatRow[] | null>(null);
  const [withdrawals, setWithdrawals] = useState<Withdrawal[] | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const [menu, setMenu] = useState(false);   // phone: settings and actions fold behind one button

  // ---------- live alerts ----------
  const [live, setLive] = useState<LiveStatus>("connecting");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [sound, setSound] = useState(() => store.get("sound") !== "off");
  // Display currency. Data is always dollars; ₪ multiplies by the latest USD→ILS rate at render time.
  const [currency, setCurrency] = useState<Currency>(() => (store.get("currency") === "ILS" ? "ILS" : "USD"));
  const [fx, setFx] = useState<Fx | null>(cachedFx);
  useEffect(() => {
    const go = () => loadFx().then((f) => f && setFx(f));
    go();
    const t = setInterval(go, 3600e3);   // the Bank of Israel publishes once a day; an open tab picks it up within the hour
    return () => clearInterval(t);
  }, []);
  useEffect(() => store.set("currency", currency), [currency]);
  const showIls = currency === "ILS" && !!fx;
  setDisplayCurrency(showIls ? "ILS" : "USD", fx?.rate ?? 0);   // before any child formats an amount
  const [perm, setPerm] = useState(() => (notificationsSupported() ? Notification.permission : "denied"));
  const soundRef = useRef(sound);
  soundRef.current = sound;
  // Web Push for this device: when on, the OS notification comes from the service worker (even with
  // the dashboard closed), so the page must not raise a second one of its own.
  const [push, setPush] = useState<PushState>(pushSupported() ? "off" : "unsupported");
  const [pushBusy, setPushBusy] = useState(false);
  const pushRef = useRef(push);
  pushRef.current = push;
  useEffect(() => {
    pushState().then(setPush).catch(() => {});
    void refreshPush();
  }, []);
  const knownFinal = useRef<Set<string> | null>(null);   // announced leads; null until the first load has seeded it
  const knownPaid = useRef<Set<string>>(new Set());       // CPA leads whose conversion was already shown
  const unseen = useRef(0);

  const dismiss = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  // One announcement per lead, when Leap has decided it — the same rule as the Telegram alerts.
  const announce = useCallback((l: Lead, test = false, kind: "lead" | "paid" = "lead") => {
    // Paid, $0 accepted and CPA look different (owner, 2026-12-16), so a $0 lead never reads like money.
    const accepted = l.status === "accepted" && l.payout > 0;
    const title = kind === "paid" ? `💰 ליד CPA הומר לתשלום – ${money(l.payout)} ${fireMarks(l.payout)}`.trim()
      : accepted ? `✅ ליד חדש – ${money(l.payout)} ${fireMarks(l.payout)}`.trim()
      : l.status === "accepted" ? "🟡 ליד חדש על $0.00 (עוד בלי תשלום)"
      : l.status === "cpa" ? "🟠 ליד CPA – ממתין לתשלום"
      : "❌ ליד נדחה";
    const tone: Toast["tone"] = kind === "paid" || accepted ? "good" : l.status === "rejected" ? "bad" : "warn";
    const body = [l.site, l.state, l.loan && `סכום מבוקש ${l.loan}`, `${leapTime(l.ts)} שעון Leap`].filter(Boolean).join(" · ") + (test ? " (בדיקה)" : "");
    const id = `${l.id}-${Date.now()}`;
    setToasts((t) => [{ id, title, body, tone } as Toast, ...t].slice(0, 5));
    setTimeout(() => dismiss(id), TOAST_MS);
    if (soundRef.current) chime(kind === "paid" || accepted);
    if (document.hidden) {
      if (pushRef.current !== "on") systemNotify(title, body, l.id);
      unseen.current++;
      document.title = `(${unseen.current}) ${BASE_TITLE}`;
    }
  }, [dismiss]);

  // Preload the ka-ching, and unlock audio on the first tap/click (required by Safari/iOS).
  useEffect(() => {
    void loadKaching();
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => { window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
  }, []);

  useEffect(() => {
    const onVis = () => { if (!document.hidden) { unseen.current = 0; document.title = BASE_TITLE; } };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const leadsRef = useRef<Lead[] | null>(null);          // what is on screen, for merging outside a render
  const fullAt = useRef(0);
  const streamed = useRef<Map<string, { l: Lead; at: number }>>(new Map());   // recent realtime rows
  const showLeads = useCallback((l: Lead[]) => { leadsRef.current = l; setLeads(l); }, []);

  const load = useCallback(async (all = true) => {
    setLoading(true);
    const started = Date.now();
    const full = all || leadsRef.current === null || started - fullAt.current > FULL_MS;
    try {
      const since = full ? 0 : started - RECENT_MS;
      const [fresh, s, w] = await Promise.all([full ? fetchLeads() : fetchLeadsSince(since), full ? fetchStats() : null, fetchWithdrawals()]);
      const during = [...streamed.current.values()].filter((x) => x.at >= started).map((x) => x.l);
      for (const [id, x] of streamed.current) if (x.at < started - 10 * 60e3) streamed.current.delete(id);   // another load may still need the newer ones
      const l = mergeLeads(leadsRef.current ?? [], fresh, since, during);
      if (full) fullAt.current = started;
      if (knownFinal.current === null) {
        knownFinal.current = new Set(l.filter(isAnnounced).map((x) => x.id));
        knownPaid.current = new Set(l.filter(isPaidCpa).map((x) => x.id));
      } else {
        // Catch up on anything the stream missed (e.g. laptop asleep), but never replay old leads.
        for (const x of l) {
          if (isAnnounced(x) && !knownFinal.current.has(x.id)) {
            knownFinal.current.add(x.id);
            if (Date.now() - (x.announcedAt as number) < CATCH_UP_MS) announce(x);
          }
          if (isPaidCpa(x) && !knownPaid.current.has(x.id)) {
            knownPaid.current.add(x.id);
            if (Date.now() - (x.paidAt as number) < CATCH_UP_MS) announce(x, false, "paid");
          }
        }
      }
      showLeads(l); if (s) setStats(s); setWithdrawals(w); setLoadedAt(Date.now()); setError(null);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, [announce, showLeads]);

  useEffect(() => {
    load();
    const t = setInterval(() => load(false), REFRESH_MS);
    const clock = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => { clearInterval(t); clearInterval(clock); };
  }, [load]);

  // IBKR portfolio: admins only, and only while its page is on screen.
  useEffect(() => {
    if (world !== "portfolio") return;
    let on = true;
    const go = () => fetchPortfolio()
      .then((p) => { if (on) { setPf(p); setPfError(null); } })
      .catch((e) => { if (on) setPfError(String((e as Error)?.message ?? e)); });
    // Indices and headlines are a bonus: when they fail the last ones stay, and the page works without them.
    const goMarket = () => fetchMarket().then((m) => { if (on) setMarket(m); }).catch(() => {});
    go(); goMarket();
    const t = setInterval(() => { if (!document.hidden) go(); }, PORTFOLIO_MS);
    const tm = setInterval(() => { if (!document.hidden) goMarket(); }, 2 * PORTFOLIO_MS);
    const onVis = () => { if (!document.hidden) go(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { on = false; clearInterval(t); clearInterval(tm); document.removeEventListener("visibilitychange", onVis); };
  }, [world]);
  useEffect(() => store.set("world", savedWorld), [savedWorld]);
  useEffect(() => store.set("pfTab", pfTab), [pfTab]);
  useEffect(() => { window.scrollTo(0, 0); }, [stock, world, pfTab]);

  const reloadWithdrawals = useCallback(async () => { setWithdrawals(await fetchWithdrawals()); }, []);

  const onLead = useCallback((raw: RawLead) => {
    if (!raw?.lead_id) return;
    const l = normalizeLead(raw);
    streamed.current.set(l.id, { l, at: Date.now() });
    if (leadsRef.current) showLeads(mergeLeads(leadsRef.current, [], Infinity, [l]));
    const known = knownFinal.current;
    if (known && isAnnounced(l) && !known.has(l.id)) { known.add(l.id); announce(l); }
    if (known && isPaidCpa(l) && !knownPaid.current.has(l.id)) { knownPaid.current.add(l.id); announce(l, false, "paid"); }
  }, [announce, showLeads]);

  const loaded = leads !== null;
  useEffect(() => {
    if (!loaded) return;   // subscribe only once the baseline exists, so old rows never look "new"
    return subscribeLive({ onLead, onWithdrawals: () => { reloadWithdrawals().catch(() => {}); },
      // Every (re)connection starts with a read: whatever changed while the stream was down is not replayed.
      onStatus: (s) => { setLive(s); if (s === "live") void load(false); } });
  }, [loaded, onLead, reloadWithdrawals, load]);

  useEffect(() => store.set("tab", tab), [tab]);
  useEffect(() => store.set("range", rangeKey), [rangeKey]);
  useEffect(() => store.set("sound", sound ? "on" : "off"), [sound]);

  const today = todayPT();
  const days = useMemo(() => (leads && stats ? buildDaily(stats, leads, today) : []), [leads, stats, today]);

  if (!leads || !stats || !withdrawals) {
    return error
      ? <Screen title="שגיאה בטעינת הנתונים" body={error} action={<button onClick={() => load()}>נסה שוב</button>} />
      : <Screen title="טוען נתונים…" />;
  }

  const cover = leadsCoverageFrom(leads);
  const firstDay = days[0]?.day ?? today;
  const range = resolveRange(rangeKey, firstDay, today);
  const openSite = (host: string) => { setSite(host); setTab("leads"); };
  const askPermission = async () => { if (notificationsSupported()) setPerm(await Notification.requestPermission()); };
  const info = (title: string, body: string, tone: Toast["tone"] = "info") => {
    const id = `info-${Date.now()}`;
    setToasts((t) => [{ id, title, body, tone }, ...t].slice(0, 5));
    setTimeout(() => dismiss(id), TOAST_MS);
  };
  const togglePush = async () => {
    setPushBusy(true);
    try {
      if (push === "on") {
        if (!confirm("לכבות התראות במכשיר הזה? מכשירים אחרים ימשיכו לקבל.")) return;
        setPush(await disablePush());
        info("🔕 ההתראות כובו במכשיר הזה", "אפשר להפעיל שוב בכל רגע.");
      } else {
        const s = await enablePush();
        setPush(s);
        setPerm(notificationsSupported() ? Notification.permission : "denied");
        if (s === "on") info("🔔 ההתראות פעילות במכשיר הזה", "כל ליד יקפוץ גם כשהדשבורד סגור. לחץ 'בדיקת התראה' כדי לראות.", "good");
        else info("ההתראות לא הופעלו", s === "denied" ? "הדפדפן חוסם התראות לאתר הזה. אפשר לשנות בהגדרות האתר (סמל המנעול בשורת הכתובת)." : "לא אושרה הרשאה.", "bad");
      }
    } catch (e) {
      info("שגיאה בהגדרת ההתראות", String((e as Error)?.message ?? e), "bad");
    } finally {
      setPushBusy(false);
    }
  };
  // Signing out also stops this device's notifications: they carry lead and portfolio figures.
  const signOut = async () => {
    try { await disablePush(); } catch { /* sign out regardless */ }
    await supabase.auth.signOut();
  };
  const testAlert = async () => {
    announce({ ...leads[0], id: "test", status: "accepted", payout: 27.8, site: "jackson", state: "MS", loan: "$100–$500" }, true);
    if (push !== "on") return;
    try {
      const r = await sendTestPush();
      info("התראת בדיקה נשלחה מהשרת", r.total ? `נשלחה ל-${r.sent} מתוך ${r.total} מכשירים שלך. היא אמורה להופיע כהתראה של המחשב.` : "לא נמצא מכשיר רשום. כבה והפעל שוב את ההתראות.", r.sent ? "good" : "bad");
    } catch (e) {
      info("שליחת הבדיקה נכשלה", String((e as Error)?.message ?? e), "bad");
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        {role === "admin" ? (
          <div className="segmented world" role="radiogroup" aria-label="מעבר בין Snap Loans לתיק ההשקעות">
            <button role="radio" aria-checked={world === "snap"} className={world === "snap" ? "seg active" : "seg"} onClick={() => setWorld("snap")}>Snap Loans</button>
            <button role="radio" aria-checked={world === "portfolio"} className={world === "portfolio" ? "seg active" : "seg"} onClick={() => { setWorld("portfolio"); setStock(null); }}>התיק</button>
          </div>
        ) : <div className="brand">Snap Loans</div>}
        <nav className="tabs" role="tablist" hidden={world !== "snap"} style={{ "--tab-count": TABS.length } as CSSProperties}>
          {TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "tab active" : "tab"} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </nav>
        <nav className="tabs" role="tablist" hidden={world !== "portfolio"} style={{ "--tab-count": PF_TABS.length } as CSSProperties}>
          {PF_TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={pfTab === t.key && !stock} className={pfTab === t.key && !stock ? "tab active" : "tab"} onClick={() => { setPfTab(t.key); setStock(null); }}>{t.label}</button>
          ))}
        </nav>
        <span className="spacer" />
        {world === "snap" && <span className={`live live-${live}`} title={live === "live" ? "לידים חדשים מופיעים כאן מיד" : "הנתונים עדיין מתרעננים כל 2 דקות"}>
          <span aria-hidden>●</span> {live === "live" ? "חי" : live === "connecting" ? "מתחבר…" : "לא מחובר"}
        </span>}
        {world === "snap" && <LeapClock />}
        <button className="icon-btn menu-btn" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-label="הגדרות ופעולות">{menu ? "✕" : "⚙"}</button>
        <div className={menu ? "tools open" : "tools"}>
        <div className="segmented" role="radiogroup" aria-label="מטבע תצוגה">
          <button role="radio" aria-checked={!showIls} className={!showIls ? "seg active" : "seg"} onClick={() => setCurrency("USD")}>$ דולר</button>
          <button role="radio" aria-checked={showIls} className={showIls ? "seg active" : "seg"} disabled={!fx}
            title={fx ? `שער ${fx.rate.toFixed(4)} ₪ לדולר, מעודכן ל-${longDay(fx.date)} (${fx.source})` : "שער הדולר עוד לא נטען"}
            onClick={() => { setCurrency("ILS"); loadFx().then((f) => f && setFx(f)); }}>₪ שקל</button>
        </div>
        {showIls && fx && <span className="muted fx-rate" title={`מקור: ${fx.source}`}>$1 = ₪{fx.rate.toFixed(3)}</span>}
        {push !== "unsupported" ? (
          <button className={push === "on" ? "small push-on" : "small"} onClick={togglePush} disabled={pushBusy || push === "denied"}
            aria-pressed={push === "on"}
            title={push === "on" ? "כל ליד מגיע כהתראה של המחשב, גם כשהדשבורד סגור. לחיצה מכבה במכשיר הזה."
              : push === "denied" ? "הדפדפן חוסם התראות לאתר הזה. אפשר לשנות בהגדרות האתר (סמל המנעול)."
              : "התראה על כל ליד ישירות במחשב, גם כשהדשבורד סגור"}>
            {pushBusy ? "רגע…" : push === "on" ? "🔔 התראות פעילות" : push === "denied" ? "🔕 התראות חסומות" : "🔔 התראות למחשב"}
          </button>
        ) : notificationsSupported() && perm !== "granted" && (
          <button className="small" onClick={askPermission} disabled={perm === "denied"}
            title={perm === "denied" ? "ההתראות חסומות בהגדרות הדפדפן לאתר הזה" : "התראה של המערכת כשהחלון ברקע"}>
            {perm === "denied" ? "🔕 התראות חסומות" : "🔔 הפעלת התראות"}
          </button>
        )}
        <button className="icon-btn" onClick={() => setSound((s) => !s)} title={sound ? "השתקת צליל" : "הפעלת צליל"} aria-pressed={sound}>{sound ? "🔊" : "🔇"}</button>
        <button className="link small" onClick={testAlert}>בדיקת התראה</button>
        <span className="muted small">{loading ? "מרענן…" : `עודכן ${relativeHe(loadedAt)}`}</span>
        <button className="icon-btn" onClick={() => load()} disabled={loading} title="רענון">⟳</button>
        <span className="muted small email" dir="ltr">{email}{role === "viewer" ? " · צפייה" : ""}</span>
        <button className="link small" onClick={signOut}>יציאה</button>
        </div>
      </header>

      <div className="rangebar" role="radiogroup" aria-label="טווח תאריכים" hidden={tab === "cash" || world !== "snap"}>
        {RANGES.map((r) => (
          <button key={r.key} role="radio" aria-checked={rangeKey === r.key} className={rangeKey === r.key ? "seg active" : "seg"} onClick={() => setRangeKey(r.key)}>{r.label}</button>
        ))}
        <span className="muted small range-dates">{longDay(range.from)}{range.from !== range.to ? ` – ${longDay(range.to)}` : ""}</span>
      </div>

      {error && <div className="alert alert-error">⚠ הרענון האחרון נכשל: {error}. מוצגים הנתונים מ{relativeHe(loadedAt)}.</div>}

      <main>
        {world === "portfolio" && (!pf
          ? <div className="card"><p className={pfError ? "field-msg bad" : "muted"}>{pfError ? `⚠ טעינת התיק נכשלה: ${pfError}` : "טוען את התיק…"}</p></div>
          : (() => {
            const open = stock ? portfolio(pf.positions, pf.account).holdings.find((h) => h.conid === stock) : undefined;
            return open ? <Stock holding={open} account={pf.account} onBack={() => setStock(null)} />
              : <Portfolio section={pfTab} positions={pf.positions} account={pf.account} onOpen={setStock} market={market} todayTrades={pf.todayTrades} />;
          })())}
        {world === "snap" && <>
        {tab === "overview" && <Overview leads={leads} days={days} cover={cover} range={range} onSite={openSite} />}
        {tab === "analytics" && <Analytics leads={leads} days={days} cover={cover} range={range} />}
        {tab === "sites" && <Sites leads={leads} cover={cover} range={range} today={today} onSite={openSite} />}
        {tab === "leads" && <Leads leads={leads} cover={cover} range={range} site={site} setSite={setSite} />}
        {tab === "cash" && <Cash days={days} withdrawals={withdrawals} onChanged={reloadWithdrawals} canEdit={role === "admin"} />}
        </>}
      </main>

      <footer className="muted small" hidden={world !== "snap"}>
        ימים לפי שעון Leap (קליפורניה), שעות בשעון ישראל. סיכומים יומיים מ-{longDay(firstDay)}, פירוט לכל ליד מ-{longDay(cover)}.
      </footer>

      <Toasts toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

function Screen({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="center-screen">
      <div className="card">
        <h2>{title}</h2>
        {body && <p>{body}</p>}
        {action}
      </div>
    </div>
  );
}
