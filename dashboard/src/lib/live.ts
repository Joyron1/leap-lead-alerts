import { supabase } from "./supabase";
import type { RawLead } from "./data";

export type LiveStatus = "connecting" | "live" | "offline";

// Row changes streamed over Supabase Realtime. The server applies the subscriber's RLS, so only
// signed-in dashboard users receive anything. Polling in App stays on as the safety net.
export function subscribeLive(h: {
  onLead: (row: RawLead) => void;
  onWithdrawals: () => void;
  onStatus: (s: LiveStatus) => void;
}): () => void {
  const ch = supabase
    .channel("dashboard-live")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "leap_leads" }, (p) => h.onLead(p.new as RawLead))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "leap_leads" }, (p) => h.onLead(p.new as RawLead))
    .on("postgres_changes", { event: "*", schema: "public", table: "withdrawals" }, () => h.onWithdrawals())
    .subscribe((status) =>
      h.onStatus(status === "SUBSCRIBED" ? "live" : status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED" ? "offline" : "connecting"));
  return () => { void supabase.removeChannel(ch); };
}

// ---------- sound + system notifications ----------
// Accepted lead: a "ka-ching" (public/kaching.mp3, synthesised for this project — no third-party sample).
// Rejected lead: one soft low note, so a $0 lead never sounds like money.
let audio: AudioContext | null = null;
let kaching: AudioBuffer | null = null;
let loading: Promise<void> | null = null;

function ctx(): AudioContext {
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  audio ??= new AC();
  return audio;
}

export function loadKaching(): Promise<void> {
  loading ??= fetch("/kaching.mp3")
    .then((r) => r.arrayBuffer())
    .then((b) => new Promise<AudioBuffer>((ok, bad) => ctx().decodeAudioData(b, ok, bad)))   // callback form: older Safari
    .then((buf) => { kaching = buf; })
    .catch(() => { loading = null; });
  return loading;
}

// Safari (iPhone home-screen app included) keeps audio muted until a user gesture. Call this from the
// first tap/click: it resumes the context and plays one silent sample, which unlocks later playback.
export function unlockAudio() {
  try {
    const c = ctx();
    if (c.state === "suspended") void c.resume();
    const s = c.createBufferSource();
    s.buffer = c.createBuffer(1, 1, 22050);
    s.connect(c.destination);
    s.start(0);
    void loadKaching();
  } catch { /* no audio support: the toast still shows */ }
}

export function chime(accepted: boolean) {
  try {
    const c = ctx();
    if (accepted && kaching) {
      const s = c.createBufferSource(), g = c.createGain();
      s.buffer = kaching; g.gain.value = 0.9;
      s.connect(g).connect(c.destination);
      s.start();
      return;
    }
    if (accepted) void loadKaching();   // not loaded yet: fall back to the two-note chime this once
    audio ??= c;
    const t = audio.currentTime;
    (accepted ? [660, 990] : [330]).forEach((f, i) => {
      const o = audio!.createOscillator(), g = audio!.createGain();
      o.type = "sine"; o.frequency.value = f;
      const s = t + i * 0.14;
      g.gain.setValueAtTime(0.0001, s);
      g.gain.exponentialRampToValueAtTime(0.18, s + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, s + 0.32);
      o.connect(g).connect(audio!.destination);
      o.start(s); o.stop(s + 0.35);
    });
  } catch { /* audio blocked until the first click on the page; the toast still shows */ }
}

export const notificationsSupported = () => typeof window !== "undefined" && "Notification" in window;

export function systemNotify(title: string, body: string, tag: string) {
  if (!notificationsSupported() || Notification.permission !== "granted") return;
  try { new Notification(title, { body, tag, icon: "/icon.svg" }); } catch { /* some browsers only allow this from a service worker */ }
}
