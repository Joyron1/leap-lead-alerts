import { useState } from "react";
import { ColumnChart, type Column } from "../components/ColumnChart";
import { BarList } from "../components/BarList";
import { StatTile } from "../components/StatTile";
import { cpaStats, dailyPoints, groupBy, hourlyPoints, monthlyPoints, periodTotals, shortSite, type Bucket, type Day, type Lead } from "../lib/data";
import { fireMarks, int, money, moneyScale, moneyShort, pct } from "../lib/format";
import { daysInclusive, leapTime, longDay, monthLabel, pacificMidnight, relativeHe, shortDay, todayPT, type Range } from "../lib/time";
import { monthForecast } from "../lib/analytics";

const STATE_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "D.C.", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas",
  KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

type TopBy = "value" | "leads";

const waitHe = (ms: number) => {
  const h = ms / 3600e3;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60e3))} דק'`;
  if (h < 48) return `${h < 10 ? h.toFixed(1) : Math.round(h)} שעות`;
  return `${(h / 24).toFixed(1)} ימים`;
};

// The top-sites / top-states lists rank by money or by number of leads; each list remembers its choice on this device.
function useTopBy(key: string): [TopBy, (v: TopBy) => void] {
  const [v, setV] = useState<TopBy>(() => (localStorage.getItem(key) === "leads" ? "leads" : "value"));
  return [v, (n) => { setV(n); localStorage.setItem(key, n); }];
}

function TopSwitch({ value, onChange }: { value: TopBy; onChange: (v: TopBy) => void }) {
  return (
    <span className="clock-switch" role="group" aria-label="דירוג לפי">
      <button type="button" className={value === "value" ? "on" : undefined} onClick={() => onChange("value")}>הכנסה</button>
      <button type="button" className={value === "leads" ? "on" : undefined} onClick={() => onChange("leads")}>לידים</button>
    </span>
  );
}

export function Overview({ leads, days, cover, range, onSite }: {
  leads: Lead[]; days: Day[]; cover: string; range: Range; onSite: (host: string) => void;
}) {
  const { cur, prev } = periodTotals(range, days, leads);
  const today = todayPT();
  const fc = monthForecast(days, today, Math.min(1, Math.max(0, (Date.now() - pacificMidnight(today)) / 86400e3)));
  const accRate = (t: { leads: number; accepted: number }) => (t.leads ? t.accepted / t.leads : 0);
  const epl = (t: { leads: number; earnings: number }) => (t.leads ? t.earnings / t.leads : 0);

  // Hour labels of the single-day chart: Leap's clock (California) by default, or Israel's; remembered on this device.
  const [clock, setClock] = useState<"leap" | "israel">(() => (localStorage.getItem("hourClock") === "israel" ? "israel" : "leap"));
  const pickClock = (c: "leap" | "israel") => { setClock(c); localStorage.setItem("hourClock", c); };
  let hourly = false;
  let cols: Column[];
  let caption: string;
  let tickLabel: (c: Column) => string;
  if (range.from === range.to && range.from >= cover) {
    // A single Leap day (today or yesterday): break it down by hour.
    hourly = true;
    cols = hourlyPoints(leads, range.from, clock).map((p) => ({ key: p.key, label: p.label, value: p.value, detail: `${p.leads} לידים` }));
    caption = clock === "leap" ? `הכנסה לפי שעה ב-${longDay(range.from)}, שעון Leap (קליפורניה)`
      : `הכנסה לפי שעה ב-${longDay(range.from)}, שעון ישראל (היום של Leap מתחיל בחצות קליפורניה)`;
    tickLabel = (c) => c.label;
  } else if (daysInclusive(range.from, range.to) > 92) {
    cols = monthlyPoints(days, range.from, range.to).map((p) => ({ key: p.key, label: p.label, value: p.value, detail: `${int(p.leads)} לידים` }));
    caption = "הכנסה לפי חודש";
    tickLabel = (c) => monthLabel(c.label);
  } else {
    cols = dailyPoints(days, range.from, range.to).map((p) => ({ key: p.key, label: p.label, value: p.value, detail: `${p.leads} לידים` }));
    caption = "הכנסה לפי יום";
    tickLabel = (c) => shortDay(c.label);
  }

  // Per-site / per-state detail only exists from the per-lead coverage start.
  const recent = leads.filter((l) => l.day >= range.from && l.day <= range.to).slice(0, 6);   // leads are newest first
  const bFrom = range.from < cover ? cover : range.from;
  const partial = range.from < cover;
  const [sitesBy, setSitesBy] = useTopBy("topSitesBy");
  const [statesBy, setStatesBy] = useTopBy("topStatesBy");
  const rank = (bs: Bucket[], by: TopBy) => (by === "leads" ? [...bs].sort((x, y) => y.leads - x.leads || y.earnings - x.earnings) : bs);
  const row = (k: Bucket, by: TopBy) => ({ value: by === "leads" ? k.leads : k.earnings, detail: by === "leads" ? money(k.earnings) : `${k.leads} לידים` });
  const sites = rank(groupBy(leads, bFrom, range.to, (l) => l.host), sitesBy).map((k) => ({
    key: k.key, label: shortSite(k.key), ...row(k, sitesBy), onClick: () => onSite(k.key),
  }));
  const cpa = cpaStats(leads, bFrom, range.to);
  const states = rank(groupBy(leads, bFrom, range.to, (l) => l.state), statesBy).map((k) => ({
    key: k.key, label: `${k.key} · ${STATE_NAMES[k.key] ?? ""}`, ...row(k, statesBy),
  }));

  // Leap's Accepted column counts CPA leads too; say how many of the accepted ones are CPA.
  const cpaInRange = leads.filter((l) => l.status === "cpa" && l.day >= range.from && l.day <= range.to).length;
  const acceptedLine = `${int(cur.accepted)} אושרו${cpaInRange ? ` (מתוכם ${int(cpaInRange)} CPA)` : ""}`;

  return (
    <div className="stack">
      <section className="tiles">
        <StatTile hero label="הכנסה" value={money(cur.earnings)} cur={cur.earnings} prev={prev?.earnings ?? null} prevLabel={range.prevLabel} />
        <StatTile label="לידים" value={int(cur.leads)} sub={acceptedLine} cur={cur.leads} prev={prev?.leads ?? null} prevLabel={range.prevLabel} />
        <StatTile label="הכנסה לליד (EPL)" value={money(epl(cur))} cur={epl(cur)} prev={prev ? epl(prev) : null} prevLabel={range.prevLabel} />
        <StatTile label="אחוז אישור" value={pct(accRate(cur))} cur={accRate(cur)} prev={prev ? accRate(prev) : null} prevLabel={range.prevLabel} />
      </section>

      {fc.pace > 0 && (
        <section className="card forecast">
          <div className="forecast-main">
            <div className="tile-label">צפי לסוף החודש ({monthLabel(fc.ym)})</div>
            <div className="tile-value num">{money(fc.forecast)}</div>
            {fc.prevMonth !== null && (() => {
              const c = fc.forecast / fc.prevMonth - 1;
              const dir = c > 0.0005 ? "up" : c < -0.0005 ? "down" : "flat";
              return (
                <div className={`delta delta-${dir}`}>
                  <span aria-hidden>{dir === "up" ? "▲" : dir === "down" ? "▼" : "●"}</span>{" "}
                  <span className="num">{dir === "down" ? "−" : dir === "up" ? "+" : ""}{pct(Math.abs(c))}</span>
                  <span className="muted"> לעומת {monthLabel(fc.prevYm)} (<span className="num">{money(fc.prevMonth)}</span>)</span>
                </div>
              );
            })()}
          </div>
          <p className="muted small">
            עד עכשיו החודש <span className="num">{money(fc.earned)}</span>. לימים שנשארו ({fc.daysLeft === 0 ? "רק היום" : `${fc.daysLeft} ועוד היום`}) הצפי לפי הקצב של 14 הימים האחרונים, <span className="num">{money(fc.pace)}</span> ליום. זו הערכה, לא התחייבות.
          </p>
        </section>
      )}

      <section className="card">
        <h2>לידי CPA</h2>
        {cpa.total ? (
          <>
            <div className="cpa-grid">
              <div><div className="tile-label">לידי CPA בטווח</div><div className="tile-value num">{int(cpa.total)}</div></div>
              <div><div className="tile-label">הומרו לתשלום</div><div className="tile-value"><span className="num">{int(cpa.paid)}</span> <span className="muted small num">({pct(cpa.paid / cpa.total)})</span></div></div>
              <div><div className="tile-label">הכנסה מההמרות</div><div className="tile-value num">{money(cpa.earnings)}</div></div>
              <div><div className="tile-label">זמן עד המרה (חציון)</div><div className="tile-value">{cpa.medianMs === null ? "—" : waitHe(cpa.medianMs)}</div></div>
            </div>
            <p className="muted small">
              {cpa.waiting ? `${int(cpa.waiting)} עדיין ממתינים לתשלום. ` : ""}
              {cpa.paid > 1 && cpa.fastestMs !== null && cpa.slowestMs !== null ? `ההמרה הכי מהירה אחרי ${waitHe(cpa.fastestMs)}, הכי איטית אחרי ${waitHe(cpa.slowestMs)}. ` : ""}
              ליד CPA נרשם ב-Leap על $0 ומשולם רק אם הוא מומר. המעקב אחרי המרות התחיל ב-16.12.2026.
            </p>
          </>
        ) : <p className="muted empty">אין לידי CPA בטווח הזה.</p>}
      </section>

      <section className="card">
        <ColumnChart data={cols} format={money} formatAxis={moneyShort} tickLabel={tickLabel} caption={caption} scale={moneyScale()}
          extra={hourly ? (
            <span className="clock-switch" role="group" aria-label="איזה שעון">
              <button type="button" className={clock === "leap" ? "on" : undefined} onClick={() => pickClock("leap")}>שעון Leap</button>
              <button type="button" className={clock === "israel" ? "on" : undefined} onClick={() => pickClock("israel")}>שעון ישראל</button>
            </span>
          ) : undefined} />
      </section>

      <section className="card">
        <h2>לידים אחרונים</h2>
        {recent.length ? (
          <ul className="feed">
            {recent.map((l) => (
              <li key={l.id}>
                <span className="who">{l.site}{l.state ? ` · ${l.state}` : ""}<small>{relativeHe(l.ts)} · <span className="num">{leapTime(l.ts)}</span> שעון Leap{l.status === "rejected" ? " · נדחה" : l.status === "pending" ? " · ממתין" : l.status === "cpa" ? (l.paidAt ? " · CPA שהומר" : " · CPA") : ""}</small></span>
                <span className={l.payout > 0 ? "amt num" : "amt rej num"}>{money(l.payout)}{l.payout >= 10 ? ` ${fireMarks(l.payout)}` : ""}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted empty">אין לידים בטווח הזה.</p>}
      </section>

      {partial && (
        <p className="note">פירוט לפי אתר ומדינה קיים רק מ-{longDay(cover)} (Leap מוחק לידים פרטניים אחרי כ-90 יום). הסכומים למעלה מכסים את כל הטווח.</p>
      )}

      <section className="two-col">
        <div className="card">
          <div className="card-head"><h2>אתרים מובילים</h2><TopSwitch value={sitesBy} onChange={setSitesBy} /></div>
          <BarList items={sites} format={sitesBy === "leads" ? int : money} />
        </div>
        <div className="card">
          <div className="card-head"><h2>מדינות מובילות</h2><TopSwitch value={statesBy} onChange={setStatesBy} /></div>
          <BarList items={states} format={statesBy === "leads" ? int : money} />
        </div>
      </section>
    </div>
  );
}
