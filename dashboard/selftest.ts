// `npm run selftest` — checks the pure data logic (no network, no credentials).
import { buildDaily, cashBox, groupBy, hourlyPoints, leadsCoverageFrom, normalizeLead, periodTotals, siteRows, type Lead, type StatRow } from "./src/lib/data";
import { fireMarks, money, moneyScale, moneyShort, niceTicks, setDisplayCurrency } from "./src/lib/format";
import { aggregate, concentration, dayRecords, heatmap, normalizePage, payoutHistogram, weekdayHour, weeklyBy, weeks, weekStart } from "./src/lib/analytics";
import { addDays, leapClock, pacificDay, pacificMidnight, resolveRange } from "./src/lib/time";

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

// --- time ---
eq("pacificDay: 06:59 UTC is still the previous Leap day (PDT)", pacificDay(Date.parse("2026-09-26T06:59:00Z")), "2026-09-25");
eq("pacificDay: 07:00 UTC is the new Leap day (PDT)", pacificDay(Date.parse("2026-09-26T07:00:00Z")), "2026-09-26");
eq("pacificMidnight in PDT = 07:00Z", new Date(pacificMidnight("2026-09-26")).toISOString(), "2026-09-26T07:00:00.000Z");
eq("pacificMidnight in PST = 08:00Z", new Date(pacificMidnight("2026-01-15")).toISOString(), "2026-01-15T08:00:00.000Z");
eq("Leap clock is Pacific time (PDT: UTC-7)", leapClock(Date.parse("2026-10-20T15:04:05Z")), "08:04:05");
eq("Leap clock in winter (PST: UTC-8)", leapClock(Date.parse("2026-12-01T15:04:05Z")), "07:04:05");
eq("addDays across month", addDays("2026-02-28", 1), "2026-03-01");
const r7 = resolveRange("7d", "2025-08-13", "2026-09-26");
eq("7d range", [r7.from, r7.to, r7.prev], ["2026-09-20", "2026-09-26", { from: "2026-09-13", to: "2026-09-19" }]);
const yd = resolveRange("yesterday", "2025-08-13", "2026-09-27");
eq("yesterday range: one finished day vs the day before", [yd.from, yd.to, yd.prev], ["2026-09-26", "2026-09-26", { from: "2026-09-25", to: "2026-09-25" }]);
eq("yesterday totals come from the daily series, not the today-cutoff path",
  periodTotals(resolveRange("yesterday", "2026-09-20", "2026-09-23"), [{ day: "2026-09-22", leads: 3, accepted: 3, earnings: 4.5 }, { day: "2026-09-21", leads: 2, accepted: 2, earnings: 1 }], []),
  { cur: { leads: 3, accepted: 3, earnings: 4.5 }, prev: { leads: 2, accepted: 2, earnings: 1 } });
const mtd = resolveRange("mtd", "2025-08-13", "2026-03-31");
eq("mtd on Mar 31 compares with all of Feb (clamped)", mtd.prev, { from: "2026-02-01", to: "2026-02-28" });
eq("all range starts at first day, no comparison", [resolveRange("all", "2025-08-13", "2026-09-26").from, resolveRange("all", "2025-08-13", "2026-09-26").prev], ["2025-08-13", null]);
eq("niceTicks(63.2)", niceTicks(63.2), [0, 20, 40, 60, 80]);
eq("niceTicks(0)", niceTicks(0), [0, 1]);
eq("money puts the sign before the $", [money(-217.55), money(1756.89), money(-0.001), moneyShort(-1500)], ["−$217.55", "$1,756.89", "$0.00", "−$1.5K"]);
eq("fireMarks matches the Telegram scale", [0.6, 9.99, 10, 27.8, 99, 150].map((p) => [...fireMarks(p)].length), [0, 0, 1, 2, 9, 10]);

// --- data ---
const L = (id: string, iso: string, domain: string, payout: number, status = "accepted", state = "TX"): Lead =>
  normalizeLead({ lead_id: id, domain, page: "/", state, status, payout, pay_model: "", source: "leap-sync",
    client_ts: iso, received_at: iso, loan_range: "100;500", loan_amount: null });
const leads = [
  L("1", "2026-09-20T15:00:00Z", "el-paso.snaploans.cash", 0.6),          // first per-lead day: partial -> ignored by the series
  L("2", "2026-09-21T15:00:00Z", "el-paso.snaploans.cash", 1.8),
  L("3", "2026-09-21T16:00:00Z", "jackson.snaploans.cash", 27.8),
  L("4", "2026-09-22T15:00:00Z", "jackson.snaploans.cash", 0, "rejected", "MS"),
];
const stats: StatRow[] = [
  { day: "2026-09-19", leads: 5, accepted: 5, earnings: 3 },
  { day: "2026-09-20", leads: 9, accepted: 9, earnings: 9.9 },   // stats wins for the partial first day
  { day: "2026-09-21", leads: 99, accepted: 99, earnings: 999 }, // per-lead rows win from here on
];
eq("coverage starts the day after the first per-lead day", leadsCoverageFrom(leads), "2026-09-21");
const days = buildDaily(stats, leads, "2026-09-23");
eq("daily series merges stats (before) and leads (from coverage)", days.map((d) => [d.day, d.leads, d.earnings]),
  [["2026-09-19", 5, 3], ["2026-09-20", 9, 9.9], ["2026-09-21", 2, 29.6], ["2026-09-22", 1, 0], ["2026-09-23", 0, 0]]);
const range = resolveRange("7d", days[0].day, "2026-09-23");
eq("period totals from the merged series", periodTotals(range, days, leads).cur, { leads: 17, accepted: 16, earnings: 42.5 });
eq("groupBy site sorted by earnings", groupBy(leads, "2026-09-21", "2026-09-23", (l) => l.site).map((b) => [b.key, b.leads, b.earnings]),
  [["jackson", 2, 27.8], ["el-paso", 1, 1.8]]);
const sr = siteRows(leads, "2026-09-21", "2026-09-23", "2026-09-23");
eq("site rows keep every site, with share", sr.map((s) => [s.key, s.leads, Math.round(s.share * 1000) / 1000]).sort(),
  [["el-paso", 1, 0.061], ["jackson", 2, 0.939]]);
const hp = hourlyPoints(leads, "2026-09-21");
eq("hourly: 24 buckets, first labelled 10:00 Israel", [hp.length, hp[0].label], [24, "10:00"]);
eq("hourly: 15:00Z = 08:00 PDT -> bucket 8, 16:00Z -> bucket 9", [hp[8].value, hp[9].value], [1.8, 27.8]);
eq("loan label", leads[0].loan, "$100–$500");

// --- cash box: the owner's own numbers, in float-hostile amounts ---
const ownerDays = [{ day: "2025-07-30", leads: 1, accepted: 1, earnings: 2 }, { day: "2026-09-26", leads: 1, accepted: 1, earnings: 6109.15 }];
eq("cash box: 6,111.15 earned − 4,354.26 withdrawn = 1,756.89 exactly",
  cashBox(ownerDays, [{ id: 1, on: "2026-09-26", amount: 4354.26, note: "", createdBy: "" }]),
  { earned: 6111.15, withdrawn: 4354.26, balance: 1756.89 });
eq("cash box: many small amounts stay exact", cashBox([{ day: "d", leads: 0, accepted: 0, earnings: 0.3 }],
  [0.1, 0.1, 0.1].map((amount, id) => ({ id, on: "d", amount, note: "", createdBy: "" }))).balance, 0);
eq("daily series starts at the first day with earnings", buildDaily([{ day: "2025-07-29", leads: 0, accepted: 0, earnings: 0 },
  { day: "2025-07-30", leads: 1, accepted: 1, earnings: 2 }], [], "2025-07-31").map((d) => d.day), ["2025-07-30", "2025-07-31"]);

// --- analytics ---
eq("weekStart is the Sunday on/before the day", [weekStart("2026-09-26"), weekStart("2026-09-20"), weekStart("2026-09-21")], ["2026-09-20", "2026-09-20", "2026-09-20"]);
eq("weekday/hour in Israel: 2026-09-21 15:00Z = Monday 18:00", weekdayHour(Date.parse("2026-09-21T15:00:00Z"), "il"), [1, 18]);
eq("weekday/hour in California: same instant = Monday 08:00", weekdayHour(Date.parse("2026-09-21T15:00:00Z"), "pt"), [1, 8]);
eq("heatmap puts leads in their cell", heatmap(leads, "pt")[1][8].leads + heatmap(leads, "pt")[1][9].leads, 2);
eq("payout histogram buckets (0, 0.6, 1.8, 27.8)", payoutHistogram(leads).map((b) => b.leads), [1, 0, 1, 1, 0, 0, 0, 1]);
eq("concentration: top 25% of these leads = 27.8 / 30.2", Math.round(concentration(leads, 0.25) * 1000) / 1000, 0.921);
eq("normalizePage strips query, trailing slash, host", [normalizePage("/get-a-loan/?utm=x"), normalizePage("https://a.snaploans.cash/Rates-Fees/"), normalizePage("/")], ["/get-a-loan", "/rates-fees", "/"]);
eq("aggregate: accept rate and EPL", (() => { const a = aggregate(leads, () => "x")[0]; return [a.leads, a.accepted, a.rejected, Math.round(a.epl * 100) / 100]; })(), [4, 3, 1, 7.55]);
eq("weeklyBy sums into the right week", weeklyBy(leads, ["jackson.snaploans.cash"], (l) => l.host, weeks("2026-09-20", "2026-09-26"), "earnings"), [[27.8]]);

// --- display currency ---
setDisplayCurrency("ILS", 3.5);
eq("ILS display multiplies by the rate", [money(10), money(-2), moneyShort(1000), moneyScale()], ["₪35.00", "−₪7.00", "₪3.5K", 3.5]);
setDisplayCurrency("ILS", 0);
eq("no rate -> stays in dollars", money(10), "$10.00");
setDisplayCurrency("USD", 3.5);
eq("back to USD", [money(10), moneyScale()], ["$10.00", 1]);

// --- records ---
const recDays = [
  { day: "2026-01-01", leads: 2, accepted: 2, earnings: 5 }, { day: "2026-01-02", leads: 0, accepted: 0, earnings: 0 },
  { day: "2026-01-03", leads: 9, accepted: 9, earnings: 3 }, { day: "2026-01-04", leads: 4, accepted: 4, earnings: 40 },
  { day: "2026-01-05", leads: 50, accepted: 50, earnings: 999 },   // today: still filling, must not count
];
const rec = dayRecords(recDays, "2026-01-05")!;
eq("records: best / worst (with leads) / most leads / zero days", [rec.best.day, rec.worst.day, rec.mostLeads.day, rec.zeroDays, rec.activeDays, rec.avg], ["2026-01-04", "2026-01-03", "2026-01-03", 1, 3, 16]);
eq("records: nothing finished yet", dayRecords(recDays.slice(4), "2026-01-05"), null);

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
if (failed) throw new Error(`${failed} self-test check(s) failed`);
