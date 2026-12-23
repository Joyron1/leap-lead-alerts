// Leap webmaster API v2 (api.leaptheory.com): the source of truth for every lead.
// The website itself (leaptheory.com) has been behind a Cloudflare challenge since 2026-12-11, so nothing
// here reads it. Secret: LEAP_LOGIN_KEY (created by the owner under API -> Login keys). The token lives 24h
// and is cached in app_secrets.leap_api_token; Leap asks not to request a new one before every call.
import { errText, getState, LEAP_TZ, NETWORK, setState } from "./common.ts";

const API = "https://api.leaptheory.com/v2";

async function apiToken(fresh: boolean): Promise<string> {
  if (!fresh) {
    try {
      const t = JSON.parse((await getState("leap_api_token")) || "{}");
      if (t.token && Number(t.exp) > Date.now() + 10 * 60e3) return String(t.token);
    } catch { /* fetch a new one */ }
  }
  const loginKey = Deno.env.get("LEAP_LOGIN_KEY");
  if (!loginKey) throw new Error("LEAP_LOGIN_KEY is not set");
  const res = await fetch(`${API}/auth/get-token`, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ loginKey }), signal: AbortSignal.timeout(15_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j?.token) throw new Error(`Leap API get-token HTTP ${res.status}`);   // never the body: it may carry the token
  const exp = Date.now() + (Number(j.expiresIn) > 0 ? Number(j.expiresIn) : 86400) * 1000;
  await setState("leap_api_token", JSON.stringify({ token: j.token, exp })).catch((e) => console.error(errText(e)));
  return String(j.token);
}

export type ApiPage = { data?: Record<string, unknown>[]; pagination?: { has_more?: boolean; total?: number }; meta?: Record<string, unknown> };
export async function apiLeads(from: string, till: string, page = 1, perPage = 500): Promise<ApiPage> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await apiToken(attempt > 0);
    const res = await fetch(`${API}/webmaster/report/leads`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ from, till, page, per_page: perPage }), signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 && attempt === 0) continue;   // token revoked or expired early: get a new one once
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`Leap API report/leads HTTP ${res.status} ${JSON.stringify(j).slice(0, 200)}`);
    // A 200 without a lead list is not "no leads": saying so keeps a changed API from looking like a quiet day.
    if (!Array.isArray(j?.data)) throw new Error("Leap API report/leads: the reply has no lead list");
    return j as ApiPage;
  }
  throw new Error("Leap API report/leads: unauthorized after a fresh token");
}

// One lead as stored. Only named, non-personal fields are copied, so whatever else Leap may add to the
// report (an email column, a ZIP) never gets further than this function.
// subid1 carries the site's slug since 2026-11-20 ("el-paso"; "main" = the network's own site).
export type Lead = { id: string; status: string; clock: string; ts: string; domain: string; state: string; earnings: number };
function siteFromSubid(s: unknown): string {
  const v = String(s ?? "").trim().toLowerCase();
  if (v === "main") return NETWORK;
  return /^[a-z0-9-]{1,60}$/.test(v) ? `${v}.${NETWORK}` : "";
}
// Wall-clock Pacific time -> UTC epoch (DST-safe).
function pacificToUtc(day: string, hh: number, mm: number, ss: number): number {
  const [y, m, d] = day.split("-").map(Number);
  const target = Date.UTC(y, m - 1, d, hh, mm);
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: LEAP_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = fmt.formatToParts(new Date(guess));
    const g = (t: string) => Number(p.find((x) => x.type === t)?.value);
    const diff = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute")) - target;
    if (!diff) break;
    guess -= diff;
  }
  return guess + ss * 1000;
}
export function toLead(r: Record<string, unknown>): Lead | null {
  const id = String(r.lead_id ?? "");
  const m = String(r.created_at ?? "").match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/);   // Pacific, per meta.timezone
  if (!/^\d{6,20}$/.test(id) || !m) return null;
  const state = String(r.state ?? "").toUpperCase();
  return {
    id, status: String(r.status ?? "").toLowerCase().slice(0, 20), clock: `${m[2]}:${m[3]}`,
    ts: new Date(pacificToUtc(m[1], Number(m[2]), Number(m[3]), Number(m[4] ?? 0))).toISOString(),
    domain: siteFromSubid(r.subid1), state: /^[A-Z]{2}$/.test(state) ? state : "",
    earnings: Math.round((Number(r.earnings) || 0) * 100) / 100,
  };
}

export async function fetchRange(from: string, till: string): Promise<Lead[]> {
  const out = new Map<string, Lead>();   // by id: a lead arriving mid-read shifts the pages and repeats a row
  let unreadable = 0;
  for (let page = 1; page <= 40; page++) {
    const r = await apiLeads(from, till, page, 500);
    for (const row of r.data ?? []) { const l = toLead(row); if (l) out.set(l.id, l); else unreadable++; }
    if (!r.pagination?.has_more) {
      if (unreadable) throw new Error(`Leap API: ${unreadable} rows in an unknown format`);
      return [...out.values()];
    }
  }
  throw new Error(`Leap API: more than 40 pages for ${from}..${till}`);
}
