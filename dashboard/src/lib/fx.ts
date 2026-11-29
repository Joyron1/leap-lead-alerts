// USD→ILS rate for the display-currency toggle. Two free, key-less, CORS-enabled sources; the request
// carries no user data. Cached in localStorage so the toggle works instantly and offline.
export type Fx = { rate: number; date: string; source: string; fetchedAt: number };

const KEY = "fx-usd-ils";
const MAX_AGE_MS = 6 * 3600e3;

export function cachedFx(): Fx | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Fx | null;
    return v && v.rate > 0 ? v : null;
  } catch { return null; }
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

// Fresh rate if the cache is older than 6h; on any failure, the last known rate (or null if none).
export async function loadFx(force = false): Promise<Fx | null> {
  const cached = cachedFx();
  if (!force && cached && Date.now() - cached.fetchedAt < MAX_AGE_MS) return cached;
  for (const src of [frankfurter, erApi]) {
    try {
      const fx = await src();
      try { localStorage.setItem(KEY, JSON.stringify(fx)); } catch { /* ignore */ }
      return fx;
    } catch { /* try the next source */ }
  }
  return cached;
}
