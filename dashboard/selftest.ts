// `npm run selftest` — checks the pure data logic (no network, no credentials).
import { buildDaily, cashBox, cpaStats, groupBy, hourlyPoints, leadsCoverageFrom, mergeLeads, normalizeLead, periodTotals, siteRows, type Lead, type StatRow } from "./src/lib/data";
import { fireMarks, money, moneyScale, moneyShort, niceTicks, setDisplayCurrency } from "./src/lib/format";
import { aggregate, concentration, dayRecords, heatmap, monthForecast, normalizePage, payoutHistogram, weekdayHour, weeklyBy, weeks, weekStart } from "./src/lib/analytics";
import { applyTrades, attachFlows, portfolio, realReturn, type Position, type Trade } from "./src/lib/portfolio";
import { flexDate, parseCashTransactions, parseFlexReply, parseFlexStatement, parseTradeConfirms, quoteSymbol } from "../supabase/functions/_shared/flex";
import { addDays, leapClock, pacificDay, pacificMidnight, resolveRange } from "./src/lib/time";

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

// --- CPA leads ---
{
  const base = { lead_id: "", domain: "x.snaploans.cash", page: null, state: "TX", pay_model: null, source: "leap-sync", received_at: "2026-12-10T18:00:00Z", loan_range: null, loan_amount: null };
  const mk = (id: string, status: string, payout: number, ts: string, cpa: string | null, paid: string | null) =>
    normalizeLead({ ...base, lead_id: id, status, payout, client_ts: ts, cpa_at: cpa, paid_at: paid });
  const L = [
    mk("a", "accepted", 2, "2026-12-10T18:00:00Z", "2026-12-10T18:01:00Z", "2026-12-10T20:00:00Z"),   // paid after 2h
    mk("b", "cpa", 0, "2026-12-10T19:00:00Z", "2026-12-10T19:01:00Z", null),                           // still waiting
    mk("c", "accepted", 1.5, "2026-12-11T18:00:00Z", "2026-12-11T18:01:00Z", "2026-12-12T00:00:00Z"),  // paid after 6h
    mk("d", "accepted", 9, "2026-12-11T18:00:00Z", null, null),                                         // never CPA
    mk("e", "cpa", 0, "2026-12-20T18:00:00Z", "2026-12-20T18:01:00Z", null),                           // outside the range
  ];
  eq("cpaStats: counts, money and time to conversion", cpaStats(L, "2026-12-10", "2026-12-11"),
    { total: 3, paid: 2, waiting: 1, earnings: 3.5, medianMs: 4 * 3600e3, fastestMs: 2 * 3600e3, slowestMs: 6 * 3600e3 });
  eq("cpaStats: empty range", cpaStats(L, "2026-12-01", "2026-12-02").total, 0);
}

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
eq("hourly, Leap clock: first bucket 00:00, bucket 8 = 08:00", [hourlyPoints(leads, "2026-09-21", "leap")[0].label, hourlyPoints(leads, "2026-09-21", "leap")[8].label], ["00:00", "08:00"]);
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

// --- IBKR portfolio ---
const FLEX = `<FlexQueryResponse queryName="dash" type="AF"><FlexStatements count="1">
<FlexStatement accountId="U0000000" fromDate="20261202" toDate="20261202" period="LastBusinessDay" whenGenerated="20261203;021455">
<AccountInformation accountId="U0000000" currency="USD" />
<EquitySummaryInBase><EquitySummaryByReportDateInBase accountId="U0000000" reportDate="20261201" cash="900" total="5000" />
<EquitySummaryByReportDateInBase accountId="U0000000" reportDate="20261202" cash="1,000.50" stock="4100" total="5100.5" /></EquitySummaryInBase>
<OpenPositions>
<OpenPosition accountId="U0000000" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" conid="265598" multiplier="1" reportDate="20261202" position="10" markPrice="350" positionValue="3500" costBasisPrice="300" costBasisMoney="3000" levelOfDetail="SUMMARY" />
<OpenPosition accountId="U0000000" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" conid="265598" multiplier="1" reportDate="20261202" position="4" markPrice="350" costBasisMoney="1100" levelOfDetail="LOT" />
<OpenPosition accountId="U0000000" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="BRK B" description="BERKSHIRE HATHAWAY INC-CL B &amp; CO" conid="72063691" multiplier="1" reportDate="20261202" position="1" markPrice="490" costBasisMoney="400" levelOfDetail="SUMMARY" />
<OpenPosition accountId="U0000000" currency="EUR" fxRateToBase="1.1" assetCategory="STK" symbol="SAP" description="SAP SE" conid="14204" multiplier="1" reportDate="20261202" position="2" markPrice="50" costBasisMoney="120" levelOfDetail="SUMMARY" />
<OpenPosition accountId="U0000000" currency="USD" fxRateToBase="1" assetCategory="OPT" symbol="AAPL  270115C00400000" description="AAPL 15JAN27 400 C" conid="9" multiplier="100" reportDate="20261202" position="-1" markPrice="2.5" costBasisMoney="-300" levelOfDetail="SUMMARY" />
</OpenPositions></FlexStatement></FlexStatements></FlexQueryResponse>`;
const fx = parseFlexStatement(FLEX);
eq("flex: lot rows are skipped, one row per instrument", fx.positions.map((p) => [p.symbol, p.quantity, p.cost_basis, p.close_price]),
  [["AAPL", 10, 3000, 350], ["AAPL  270115C00400000", -1, -300, 2.5], ["BRK B", 1, 400, 490], ["SAP", 2, 120, 50]]);
eq("flex: cash / nav / date come from the last day of the NAV section", [fx.cash, fx.nav, fx.report_date, fx.base_currency, fx.hasPositionsSection], [1000.5, 5100.5, "2026-12-02", "USD", true]);
eq("flex: entities in descriptions are decoded", fx.positions[2].description, "BERKSHIRE HATHAWAY INC-CL B & CO");
eq("flex: a query without Open Positions is not an empty portfolio", parseFlexStatement("<FlexQueryResponse><FlexStatements><FlexStatement toDate=\"20261202\"/></FlexStatements></FlexQueryResponse>").hasPositionsSection, false);
eq("flex: an empty Open Positions section is an empty portfolio", [parseFlexStatement("<FlexQueryResponse><OpenPositions/></FlexQueryResponse>").hasPositionsSection, parseFlexStatement("<FlexQueryResponse><OpenPositions/></FlexQueryResponse>").positions.length], [true, 0]);
eq("flex: SendRequest replies", [
  parseFlexReply("<FlexStatementResponse timestamp='x'><Status>Success</Status><ReferenceCode>123</ReferenceCode><Url>https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url></FlexStatementResponse>")?.reference,
  parseFlexReply("<FlexStatementResponse timestamp='x'><Status>Warn</Status><ErrorCode>1019</ErrorCode><ErrorMessage>Statement generation in progress. Please try again shortly.</ErrorMessage></FlexStatementResponse>")?.code,
  parseFlexReply(FLEX)], ["123", "1019", null]);
eq("flex dates", [flexDate("20261202"), flexDate("2026-12-02;101500"), flexDate("")], ["2026-12-02", "2026-12-02", null]);
eq("quote symbols: US stocks only, class shares with a dash", fx.positions.map(quoteSymbol), ["AAPL", null, "BRK-B", null]);

const toPos = (p: (typeof fx.positions)[number], last: number | null, prev: number | null): Position => ({
  conid: p.conid, symbol: p.symbol, description: p.description, assetClass: p.asset_class, currency: p.currency, quantity: p.quantity,
  multiplier: p.multiplier, costBasis: p.cost_basis, closePrice: p.close_price, fxToBase: p.fx_to_base, lastPrice: last, prevClose: prev, quoteAt: last ? 1000 : null,
});
const pfo = portfolio([toPos(fx.positions[0], 360, 350), toPos(fx.positions[1], null, null), toPos(fx.positions[2], 500, 490), toPos(fx.positions[3], null, null)],
  { base: "USD", cash: 1000.5, navReported: 5100.5, reportDate: "2026-12-02", syncedAt: 1, syncError: null, quoteError: null });
const r2 = (x: number | null) => (x === null ? null : Math.round(x * 100) / 100);
eq("portfolio: quoted rows use the live price, the rest the IBKR close, in base currency", pfo.holdings.map((h) => [h.symbol, r2(h.value), h.quoted]),
  [["AAPL", 3600, true], ["BRK B", 500, true], ["AAPL  270115C00400000", -250, false], ["SAP", 110, false]]);
eq("portfolio: totals", [r2(pfo.invested), r2(pfo.total), r2(pfo.dayChange), r2(pfo.pnl), pfo.unquoted, pfo.quoteAt], [3960, 4960.5, 110, 728, 2, 1000]);
eq("portfolio: day % is against yesterday's total", r2((pfo.dayPct ?? 0) * 100), r2((110 / 4850.5) * 100));
eq("portfolio: a short option's profit is positive when its price fell", r2(pfo.holdings[2].pnl), 50);
eq("portfolio: no quotes at all means the day change is unknown, not zero", portfolio([toPos(fx.positions[3], null, null)], null).dayChange, null);

// --- month-end forecast: $10/day for the last 14 days, Nov 2026 = $300, Dec 1-3 = $30, Dec 4 so far $4 at half a day ---
const fcDays = [
  ...Array.from({ length: 30 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, leads: 1, accepted: 1, earnings: 10 })),
  ...["01", "02", "03"].map((d) => ({ day: `2026-12-${d}`, leads: 1, accepted: 1, earnings: 10 })),
  { day: "2026-12-04", leads: 1, accepted: 1, earnings: 4 },
];
const fc = monthForecast(fcDays, "2026-12-04", 0.5);
eq("forecast: earned + 14-day pace for the rest of today and the 27 later days", [r2(fc.earned), r2(fc.pace), fc.daysLeft, r2(fc.forecast), fc.prevMonth],
  [34, 10, 27, 34 + 10 * 27.5, 300]);

// --- today's trades on top of the daily statement ---
const TC = `<FlexQueryResponse><FlexStatements><FlexStatement><TradeConfirms>
<TradeConfirm currency="USD" assetCategory="STK" symbol="BB" description="BLACKBERRY LTD" conid="1" multiplier="1" transactionType="ExchTrade" tradeID="T1" execID="E1" dateTime="20261204;101502" tradeDate="20261204" buySell="SELL" quantity="-100" price="4.5" netCash="449" />
<TradeConfirm currency="USD" assetCategory="STK" symbol="BB" description="BLACKBERRY LTD" conid="1" multiplier="1" tradeID="T2" execID="E2" dateTime="20261204;101503" tradeDate="20261204" buySell="SELL" quantity="-11.3955" price="4.5" netCash="51.28" />
<TradeConfirm currency="USD" assetCategory="STK" symbol="AMD" description="ADVANCED MICRO" conid="9" multiplier="1" tradeID="T3" execID="E3" dateTime="20261204;111000" tradeDate="20261204" buySell="BUY" quantity="2" price="200" netCash="-401" />
<TradeConfirm currency="USD" assetCategory="STK" symbol="NVDA" conid="2" multiplier="1" tradeID="T4" execID="E4" dateTime="20261204;120000" tradeDate="20261204" buySell="SELL" quantity="-5" price="180" netCash="899" />
<TradeConfirm currency="USD" assetCategory="STK" symbol="NVDA" conid="2" multiplier="1" tradeID="T5" execID="E5" dateTime="20261204;120100" tradeDate="20261204" buySell="SELL (Ca.)" quantity="5" price="180" netCash="-899" />
</TradeConfirms></FlexStatement></FlexStatements></FlexQueryResponse>`;
const tc = parseTradeConfirms(TC);
eq("trades: parsed, signed, cancellations skipped", tc.map((t) => [t.symbol, t.quantity, t.trade_date, t.trade_time]),
  [["BB", -100, "2026-12-04", "10:15:02"], ["BB", -11.3955, "2026-12-04", "10:15:03"], ["AMD", 2, "2026-12-04", "11:10:00"], ["NVDA", -5, "2026-12-04", "12:00:00"]]);
const toTrade = (t: ReturnType<typeof parseTradeConfirms>[number]): Trade => ({
  execId: t.exec_id, conid: t.conid, symbol: t.symbol, description: t.description, assetClass: t.asset_class, currency: t.currency,
  multiplier: t.multiplier, quantity: t.quantity, price: t.price, netCash: t.net_cash, tradeDate: t.trade_date, tradeTime: t.trade_time,
});
const basePos = (conid: string, symbol: string, quantity: number, costBasis: number): Position => ({
  conid, symbol, description: "", assetClass: "STK", currency: "USD", quantity, multiplier: 1, costBasis, closePrice: 5,
  fxToBase: 1, lastPrice: null, prevClose: null, quoteAt: null,
});
const acct = { base: "USD", cash: 1000, navReported: null, reportDate: "2026-12-03", syncedAt: null, syncError: null, quoteError: null };
const at = applyTrades([basePos("1", "BB", 111.3955, 500), basePos("2", "NVDA", 10, 1500)], acct, tc.map(toTrade));
eq("trades: a sold-out position disappears, a new buy appears, a partial sale keeps average cost",
  at.positions.map((p) => [p.symbol, r2(p.quantity), r2(p.costBasis)]), [["NVDA", 5, 750], ["AMD", 2, 400]]);
eq("trades: cash takes each trade's net cash", r2(at.account?.cash ?? null), r2(1000 + 449 + 51.28 - 401 + 899));
const ph = { ...basePos("9", "AMD", 0, 0), closePrice: 200, lastPrice: 210, prevClose: 190, quoteAt: 1 };
const withPh = applyTrades([basePos("2", "NVDA", 10, 1500), ph], acct, tc.map(toTrade)).positions.find((p) => p.symbol === "AMD");
eq("trades: a stock bought today keeps its live quote, and today's change is against the purchase price",
  [withPh?.quantity, withPh?.lastPrice, withPh?.prevClose], [2, 210, 200]);
eq("trades: a placeholder without trades is not shown", applyTrades([ph], { ...acct, reportDate: "2026-12-04" }, []).positions.length, 0);
eq("trades: the next statement covers that day, so nothing is applied twice",
  applyTrades([basePos("2", "NVDA", 5, 750)], { ...acct, reportDate: "2026-12-04" }, tc.map(toTrade)).applied.length, 0);

// ---------- cash transactions, deposits and the real return ----------
const CT = `<CashTransactions>
<CashTransaction currency="ILS" fxRateToBase="0.3355" type="Deposits/Withdrawals" amount="6700" reportDate="20260629" dateTime="20260629" transactionID="11" levelOfDetail="DETAIL" description="CASH RECEIPTS / BANK XYZ 12345" />
<CashTransaction currency="USD" fxRateToBase="1" type="Dividends" amount="1.3" reportDate="20260901" symbol="KLAC" transactionID="12" levelOfDetail="DETAIL" description="KLAC CASH DIVIDEND" />
<CashTransaction currency="USD" fxRateToBase="1" type="Dividends" amount="1.3" reportDate="20260901" symbol="KLAC" levelOfDetail="SUMMARY" />
</CashTransactions>`;
const ct = parseCashTransactions(CT);
eq("cash tx: summary rows skipped", ct.length, 2);
eq("cash tx: deposit in base currency", ct[0].amount_base, 2247.85);
eq("cash tx: a deposit keeps no description (bank details)", ct[0].description, null);
eq("cash tx: dividend keeps symbol and text", [ct[1].symbol, ct[1].description], ["KLAC", "KLAC CASH DIVIDEND"]);

const dv = (day: string, nav: number, spx: number | null = null) => ({ day, nav, spx, flow: 0 });
const withFlows = attachFlows([dv("2026-07-01", 1000, 100), dv("2026-07-02", 1100, 101), dv("2026-07-06", 2200, 102)],
  [{ id: "a", day: "2026-07-01", type: "Deposits/Withdrawals", currency: "USD", amount: 1000, amountBase: 1000, symbol: null, description: null },
   { id: "b", day: "2026-07-04", type: "Deposits/Withdrawals", currency: "USD", amount: 1000, amountBase: 1000, symbol: null, description: null },
   { id: "c", day: "2026-07-04", type: "Dividends", currency: "USD", amount: 5, amountBase: 5, symbol: "X", description: null }]);
eq("flows: first-day deposit is already in the value, weekend deposit lands on Monday, dividends are not flows", withFlows.map((r) => r.flow), [0, 0, 1000]);
const rr = realReturn(withFlows);
eq("real return: +10%, then +100 more on 1100 after a 1000 deposit = +20%", Math.round(rr.points[2].ret * 1e6) / 1e6, 0.2);
eq("real return: S&P over the same days", Math.round(rr.points[2].spx! * 1e6) / 1e6, 0.02);
eq("real return: money in and actual gain", [rr.deposits, rr.gain], [1000, 200]);

// ---------- refreshing the leads on screen ----------
const got = (id: string, received: string, payout = 1, status = "accepted") =>
  normalizeLead({ lead_id: id, domain: "x.snaploans.cash", page: "", state: "TX", status, payout, pay_model: "", source: "xhr",
    client_ts: received, received_at: received, loan_range: null, loan_amount: null });
const onScreen = [got("new", "2026-12-20T10:00:00Z", 0), got("gone", "2026-12-20T09:00:00Z"), got("old", "2026-11-01T10:00:00Z", 7)];
const since = Date.parse("2026-12-15T00:00:00Z");
const ids = (ls: Lead[]) => ls.map((l) => `${l.id}:${l.payout}`);
eq("refresh: old rows stay, recent ones follow the server, dropped ones go",
  ids(mergeLeads(onScreen, [got("new", "2026-12-20T10:00:00Z", 5), got("newer", "2026-12-21T10:00:00Z")], since)), ["newer:1", "new:5", "old:7"]);
eq("refresh: a row that streamed in meanwhile wins over the older reply",
  ids(mergeLeads(onScreen, [got("new", "2026-12-20T10:00:00Z", 0)], since, [got("new", "2026-12-20T10:00:00Z", 9)])), ["new:9", "old:7"]);
eq("stream: one row is added to what is there", ids(mergeLeads(onScreen, [], Infinity, [got("x", "2026-12-22T10:00:00Z", 3)])), ["x:3", "new:0", "gone:1", "old:7"]);
eq("leads Leap does not know are not counted", ids(mergeLeads([], [got("fake", "2026-12-20T10:00:00Z", 0, "unverified"), got("ok", "2026-12-20T10:00:00Z")], 0)), ["ok:1"]);

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
if (failed) throw new Error(`${failed} self-test check(s) failed`);
