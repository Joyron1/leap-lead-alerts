// USD→ILS rate for the display-currency toggle: the Bank of Israel representative rate ("שער יציג"),
// stored daily in public.fx_rates by the fx-rate function (the Bank of Israel API refuses browser calls).
// If that table cannot be read (not signed in yet, empty), two free key-less sources stand in; their
// requests carry no user data. Cached in localStorage so the toggle works instantly and offline.
import { supabase } from "./supabase";

export type Fx = { rate: number; date: string; source: string; fetchedAt: number };

export const BOI_SOURCE = "בנק ישראל, שער יציג";
const KEY = "fx-usd-ils";
const MAX_AGE_MS = 1 * 3600e3;

export function cachedFx(): Fx | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Fx | null;
    return v && v.rate > 0 ? v : null;
  } catch { return null; }
}

async function bankOfIsrael(): Promise<Fx> {
  const { data, error } = await supabase.from("fx_rates").select("day,usd_ils").order("day", { ascending: false }).limit(1).maybeSingle();
  const rate = Number(data?.usd_ils);
  if (error || !data || !(rate > 0)) throw new Error("fx_rates: no rate");
  return { rate, date: String(data.day), source: BOI_SOURCE, fetchedAt: Date.now() };
}

async function frankfurter(): Promise<Fx> {
  // European Central Bank reference rate, published on business days.
  const r = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=ILS");
  const j = await r.json();
  const rate = Number(j?.rates?.ILS);
  if (!(rate > 0)) throw new Error("frankfurter: no rate");
  return { rate, date: String(j.date), source: "ECB", fetchedAt: Date.now() };
}

async function erApi(): Promise<Fx> {
  const r = await fetch("https://open.er-api.com/v6/latest/USD");
  const j = await r.json();
  const rate = Number(j?.rates?.ILS);
  if (!(rate > 0)) throw new Error("er-api: no rate");
  return { rate, date: new Date((j.time_last_update_unix ?? Date.now() / 1000) * 1000).toISOString().slice(0, 10), source: "exchangerate-api", fetchedAt: Date.now() };
}

// Fresh rate if the cache is older than an hour, or is a stand-in rate rather than the Bank of Israel's.
// On any failure, the last known rate (or null if none).
export async function loadFx(force = false): Promise<Fx | null> {
  const cached = cachedFx();
  if (!force && cached && cached.source === BOI_SOURCE && Date.now() - cached.fetchedAt < MAX_AGE_MS) return cached;
  for (const src of [bankOfIsrael, frankfurter, erApi]) {
    try {
      const fx = await src();
      // A stand-in never replaces a cached Bank of Israel rate.
      if (fx.source !== BOI_SOURCE && cached?.source === BOI_SOURCE) return cached;
      try { localStorage.setItem(KEY, JSON.stringify(fx)); } catch { /* ignore */ }
      return fx;
    } catch { /* try the next source */ }
  }
  return cached;
}
