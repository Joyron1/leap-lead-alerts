// Runs the real lead-alert and leap-sync code against an in-memory table, a fake Leap API and a fake Telegram.
// No network, no Deno, no secrets:   node supabase/tests/leads.test.mjs   (needs dashboard/node_modules for esbuild)
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const esbuild = createRequire(join(root, "dashboard/package.json"))("esbuild");
const out = mkdtempSync(join(tmpdir(), "leads-test-"));

// ---------- fakes ----------
const w = globalThis.world = { rows: [], secrets: {}, leap: [], leapDown: false, tgDown: 0, sent: [], calls: 0 };
const table = (name) => (name === "leap_leads" ? w.rows : name === "app_secrets" ? Object.entries(w.secrets).map(([key, value]) => ({ key, value })) : []);
class Query {
  constructor(name) { this.name = name; this.f = []; this.op = "select"; }
  select(c) { this.cols = c; return this; }
  update(p) { this.op = "update"; this.patch = p; return this; }
  upsert(p, o) { this.op = "upsert"; this.patch = p; this.o = o; return this; }
  eq(k, v) { this.f.push((r) => v !== null && r[k] === v); return this; }
  neq(k, v) { this.f.push((r) => r[k] !== v); return this; }
  is(k, v) { this.f.push((r) => (r[k] ?? null) === v); return this; }
  not(k, _op, v) { this.f.push((r) => (r[k] ?? null) !== v); return this; }
  in(k, v) { this.f.push((r) => v.includes(r[k])); return this; }
  gte(k, v) { this.f.push((r) => r[k] != null && Date.parse(r[k]) >= Date.parse(v)); return this; }
  lt(k, v) { this.f.push((r) => r[k] != null && Date.parse(r[k]) < Date.parse(v)); return this; }
  or(s) { const k = s.split(".")[0]; this.f.push((r) => r[k] == null || r[k] === ""); return this; }
  order() { return this; }
  limit() { return this; }
  maybeSingle() { this.single = true; return this; }
  async then(ok) {
    await null;
    let data;
    if (this.op === "upsert") {
      if (this.name === "app_secrets") { w.secrets[this.patch.key] = this.patch.value; data = [this.patch]; }
      else if (w.rows.some((r) => r.lead_id === this.patch.lead_id)) data = [];
      else { const r = { received_at: new Date().toISOString(), announced_at: null, digested_at: null, telegram_sent: false, telegram_error: null, cpa_at: null, ...this.patch }; stamp(r); w.rows.push(r); data = [r]; }
    } else {
      const hit = table(this.name).filter((r) => this.f.every((g) => g(r)));
      if (this.op === "update") for (const r of hit) { Object.assign(r, this.patch); stamp(r); }
      data = hit.map((r) => ({ ...r }));
    }
    ok({ data: this.single ? data[0] ?? null : data, error: null });
  }
}
function stamp(r) { if (r.status === "cpa") r.cpa_at ??= new Date().toISOString(); }
globalThis.fakeClient = () => ({ from: (n) => new Query(n), rpc: async () => ({ data: [], error: null }) });
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  const reply = (o, status = 200) => new Response(JSON.stringify(o), { status });
  if (String(url).includes("api.telegram.org")) {
    if (w.tgDown > 0) { w.tgDown--; return reply({ ok: false }, 400); }
    if (body.text.includes("🆔")) w.sent.push(body.text);   // lead messages only: at :00 and :30 the watchdog may speak too
    return reply({ ok: true });
  }
  if (String(url).endsWith("get-token")) return reply({ token: "t", expiresIn: 86400 });
  w.calls++;
  if (w.leapDown) return reply({ error: "down" }, 500);
  return reply({ data: [...w.leap].reverse(), pagination: { has_more: false } });
};
let handler;
globalThis.Deno = { env: { get: () => "x" }, serve: (h) => { handler = h; } };
console.error = console.warn = () => {};

async function load(fn) {
  const file = join(out, fn + ".mjs");
  await esbuild.build({
    entryPoints: [join(root, `supabase/functions/${fn}/index.ts`)], outfile: file, bundle: true, format: "esm", target: "es2022", logLevel: "error",
    plugins: [{ name: "stubs", setup(b) {
      b.onResolve({ filter: /^(jsr|npm):/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const createClient = globalThis.fakeClient;" }));
    } }],
  });
  await import(pathToFileURL(file).href);
  return handler;
}
const lead = await load("lead-alert"), sync = await load("leap-sync");

// ---------- helpers ----------
const pacific = (ms) => new Date(ms).toLocaleString("sv-SE", { timeZone: "America/Los_Angeles" });
const inLeap = (id, status, earnings, agoMin = 5, subid1 = "el-paso") => ({ lead_id: id, status, earnings, state: "TX", subid1, created_at: pacific(Date.now() - agoMin * 60e3), email: "never@stored.example" });
const reset = () => { Object.assign(w, { rows: [], leap: [], leapDown: false, tgDown: 0, sent: [], calls: 0, secrets: { cron_key: "k", alert_min_payout: "0" } }); };
const ping = (body, origin = "https://el-paso.snaploans.cash") => lead(new Request("https://f/", { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify(body) }));
const run = async (body = { cron: true }) => (await sync(new Request("https://f/", { method: "POST", headers: { "x-cron-key": "k" }, body: JSON.stringify(body) }))).json();
const P = (id, more = {}) => ({ leadId: id, status: "accepted", payout: 5, state: "TX", page: "/apply?email=a@b.c", loanRange: "100;500", ts: new Date().toISOString(), ...more });
let failed = 0, n = 0;
const eq = (name, got, want) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { failed++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); } };

// ---------- a normal lead ----------
reset(); w.leap = [inLeap("100000001", "accepted", 12.5)];
await ping(P("100000001"));
eq("announced at once, with Leap's amount", [w.sent.length, w.sent[0].includes("$12.50"), w.sent[0].includes("$100–$500"), w.rows[0].payout, w.rows[0].status], [1, true, true, 12.5, "accepted"]);
eq("page keeps no query string", w.rows[0].page, "/apply");
await ping(P("100000001")); await run(); await run();
eq("never announced twice", w.sent.length, 1);
eq("no personal data stored", JSON.stringify(w.rows).includes("@"), false);

// ---------- not in Leap yet / missed by the browser ----------
reset(); await ping(P("100000002"));
eq("unknown to Leap: stored as pending, nothing sent", [w.sent.length, w.rows[0].status, w.rows[0].payout], [0, "pending", 0]);
w.leap = [inLeap("100000002", "accepted", 3), inLeap("100000003", "accepted", 0.4, 6)]; await run();
eq("the sync announces both, oldest first", w.sent.map((t) => t.match(/\d{9}/)[0]), ["100000003", "100000002"]);
eq("missed lead gets its site", w.rows.find((r) => r.lead_id === "100000003").domain, "el-paso.snaploans.cash");
eq("browser details survive in the sync's message", w.sent[1].includes("$100–$500"), true);

// ---------- forged pings ----------
reset(); w.leap = [inLeap("100000004", "accepted", 1)];
eq("other origins are refused", (await ping(P("100000005"), "https://evil.example")).status, 403);
eq("look-alike origin is refused", (await ping(P("100000005"), "https://evilsnaploans.cash")).status, 403);
eq("made-up id format is refused", (await ping(P("FAKE-1"))).status, 400);
await ping(P("999999999", { payout: 900 }));
eq("a made-up lead sends nothing and earns nothing", [w.sent.length, w.rows[0].payout], [0, 0]);
w.rows[0].received_at = w.rows[0].client_ts = new Date(Date.now() - 40 * 60e3).toISOString();
eq("and is marked unverified", [(await run()).unverified, w.rows.find((r) => r.lead_id === "999999999").status], [1, "unverified"]);
w.leap.push(inLeap("999999999", "accepted", 2, 40)); await run();
eq("until Leap lists it after all", w.rows.find((r) => r.lead_id === "999999999").status, "accepted");
reset(); await ping(P("100000006")); w.rows[0].received_at = w.rows[0].client_ts = new Date(Date.now() - 40 * 60e3).toISOString();
eq("an empty answer from Leap marks nothing", [(await run()).unverified, w.rows[0].status], [0, "pending"]);

// ---------- Telegram fails ----------
reset(); w.leap = [inLeap("100000007", "accepted", 7)]; w.tgDown = 1;
await ping(P("100000007"));
eq("refused by Telegram", [w.sent.length, w.rows[0].telegram_sent], [0, false]);
await run(); await run();
eq("the next run sends it, once", [w.sent.length, w.rows[0].telegram_sent, w.rows[0].telegram_error], [1, true, null]);
w.rows[0].telegram_error = `new sending ${new Date().toISOString()}`; await run();
eq("a message on its way is left alone", w.sent.length, 1);
w.rows[0].telegram_error = `new sending ${new Date(Date.now() - 5 * 60e3).toISOString()}`; await run();
eq("a run that died half way is picked up", w.sent.length, 2);

// ---------- $0 and CPA ----------
reset(); w.leap = [inLeap("100000008", "accepted", 0, 1), inLeap("100000009", "cpa", 0)]; await run();
eq("fresh $0 waits, CPA is announced as CPA", [w.sent.length, w.sent[0].includes("🟠")], [1, true]);
w.leap[1].earnings = 40; w.leap[1].status = "accepted"; w.tgDown = 1;
await run();
eq("conversion message refused", w.sent.length, 1);
await run(); await run();
eq("conversion is sent once, as a conversion", [w.sent.length, w.sent[1].includes("הומר לתשלום – $40.00")], [2, true]);
reset(); w.leap = [inLeap("100000010", "cpa", 0)]; await run(); w.leap[0].earnings = 9;
await Promise.all([run(), run()]);
eq("two overlapping runs report a conversion once", w.sent.length, 2);
reset(); w.leap = [inLeap("100000011", "accepted", 6)]; await Promise.all([run(), run(), ping(P("100000011"))]);
eq("sync, sync and browser together: one message", w.sent.length, 1);

// ---------- clock, outage, backfill ----------
reset(); w.leap = [inLeap("100000012", "accepted", 2)];
await ping(P("100000012", { ts: new Date(Date.now() - 17 * 864e5).toISOString() }));
eq("a wrong visitor clock is not stored", w.rows[0].client_ts, null);
await run();
eq("Leap's time is filled in", Math.abs(Date.parse(w.rows[0].client_ts) - (Date.now() - 5 * 60e3)) < 5000, true);
reset(); w.leapDown = true; await ping(P("100000013"));
eq("Leap down: the browser's report is announced", [w.sent.length, w.rows[0].payout], [1, 5]);
reset(); w.leap = [inLeap("100000014", "accepted", 5)]; await run({ alert: false }); await run();
eq("a silent backfill stays silent", w.sent.length, 0);
reset(); w.leap = [inLeap("100000015", "accepted", 5, 7 * 60)]; await run();
eq("leads older than 6h are not news", [w.sent.length, w.rows.length], [0, 1]);
eq("wrong key", (await sync(new Request("https://f/", { method: "POST", headers: { "x-cron-key": "no" }, body: "{}" }))).status, 403);

rmSync(out, { recursive: true, force: true });
console.log(failed ? `${failed} of ${n} checks FAILED` : `leads: ${n} checks passed`);
process.exitCode = failed ? 1 : 0;
