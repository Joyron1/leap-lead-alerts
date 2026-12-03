# Snap Loans dashboard

Private web dashboard over the lead data the Supabase functions collect (`leap_leads`,
`leap_daily_stats`). React + Vite, no server of its own: the browser reads Supabase directly with
the **publishable** key, and the RLS policies from `supabase/migrations/20260926000100_dashboard_access.sql`
decide what a signed-in user may see.

**Live:** <https://leap-lead-alerts.vercel.app> — Vercel project in the `snap-loans-cash` team, Root
Directory `dashboard`, env vars `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY`. Every push to
`main` deploys automatically; Vercel reports the result as a commit status on GitHub.

## Run it locally

Windows: double-click `start-dashboard.cmd` — it starts the server in WSL and opens
<http://localhost:5180>. Or from WSL:

```bash
cd ~/projects/leap-lead-alerts/dashboard
npm install        # first time only
npm run dev        # http://localhost:5180
```

Needs `dashboard/.env.local` (git-ignored) — copy `.env.example` and fill in the publishable key
(Supabase dashboard → Project Settings → API Keys, or the Supabase MCP `get_publishable_keys`).

To get an app window and icon instead of a browser tab: in Chrome/Edge open the dashboard and use
**⋮ → Cast, save and share → Install page as app** (Edge: **Apps → Install this site as an app**).
The installed app only works while the local server is running, until this is on Vercel.

## First sign-in

1. Open the app → **פעם ראשונה? יצירת משתמש**, with an email that is in `public.dashboard_users`
   (seeded with jron81@gmail.com) and a password.
2. Click the confirmation link in the email. If it lands on a wrong page, ignore that — the account
   is confirmed either way. To make it land here, add `http://localhost:5180` (and later the Vercel
   URL) under Supabase → Authentication → URL Configuration → Redirect URLs.
3. Back in the app, sign in.

Access rule: signed in **and** email in `dashboard_users` **and** email confirmed. Anyone else who
signs up sees an "אין הרשאה" screen and zero rows. To add a person:
`insert into public.dashboard_users (email) values ('someone@example.com');`
Before going public on Vercel, also turn off open sign-ups (Authentication → Sign In / Providers).

## What's in it

- **סקירה** — revenue (hero), leads, EPL, accept rate vs the previous period; revenue per hour /
  day / month depending on the range; top sites and states (click a site to see its leads).
- **אתרים** — every site that ever produced a lead: leads, accepted, revenue, EPL, share, last 7
  days vs the 7 before, time since the last lead, and a ⚠ flag after 3 quiet days. Sortable.
- **לידים** — every lead with filters (site, state, status, source, free text), paging, CSV export.

Ranges: היום / 7 / 30 / 90 ימים / החודש / הכל. Days are Leap days (America/Los_Angeles), times are
shown in Israel time. Data refreshes every 2 minutes.

Two data sources, one series: `leap_daily_stats` (whole history since 2025-08-13, refreshed daily)
before the per-lead coverage starts, `leap_leads` (live, per lead) from then on. Leap itself deletes
per-lead rows after ~90 days, so per-site/per-state detail only exists from the backfill onward.

- **ניתוח** — insights (EPL, most profitable state per lead, best hour, revenue concentration),
  weekly trend comparing up to 5 sites on any metric, a US tile map + ranked states, a
  weekday × hour heatmap (Israel or California time), a per-site table with sparklines, payout
  distribution, EPL by requested loan amount, landing pages, and monthly leads / EPL for the whole
  history. Site and state filters cross-filter every view (each view ignores its own dimension).
- **קופה** — balance = all-time earnings − withdrawals; admins add/delete withdrawals, viewers read.
- **התיק** (admins only; reached with the Snap Loans / התיק switch in the header, not a tab) — the
  owners' IBKR portfolio, read-only: total value, today's change, cash, unrealized profit, and a holdings
  table. A row opens that instrument's page (`pages/Stock.tsx`): price chart over 1 day to 5 years with
  the owners' average cost marked, the position, and the day's market figures (`?page=stock` in the preview), and a daily written summary in Hebrew (`ibkr_summaries`, written by Claude from public data after the US close; information only, never advice). Holdings come once a day from IBKR (`ibkr-sync`), prices move
  every 2 minutes during US market hours; the page re-reads every minute while it is open. Preview:
  `/preview.html?page=portfolio`.

Live alerts: Realtime on `leap_leads` → toast + chime + unread count in the tab title while the
dashboard is open. **Web Push** (button "🔔 התראות למחשב", per device): `public/sw.js` shows an OS
notification for every lead even when the dashboard is closed — sent by the `push-send` edge function
from a database trigger. While push is on for a device, the page does not raise its own OS
notification (no duplicates). "בדיקת התראה" sends a real test push through the server. iPhone: only
after "Add to Home Screen" (iOS 16.4+).

Sound: an accepted lead plays `public/kaching.mp3` (synthesised for this project, no third-party
sample); a rejected lead plays one soft low note. Safari/iOS keeps audio muted until the first tap,
so the app unlocks audio on the first pointer/key event. When the dashboard is open and visible, the
service worker shows the push notification silently so the two sounds don't stack.
**Limitation:** the sound of a push notification that arrives while the app is closed is chosen by the
OS (iOS: the default alert sound) — a web app cannot set a custom notification sound. For a ka-ching
on the iPhone with the app closed, set `kaching.mp3` as the custom notification sound of the Telegram
bot chat (Telegram supports per-chat custom sounds).

## Visual check without signing in

`npm run dev`, then open <http://localhost:5180/preview.html>: the analysis and overview pages
rendered with **synthetic** data. Dev-only; not part of the production build.

## Checks

```bash
npm run typecheck   # tsc
npm run selftest    # pure data/time logic, no network
npm run build       # production bundle in dist/
```

## Design: "Soft wallet" (since 2026-12-03)

One committed dark theme chosen by the owner (no light mode): the soft layout (large rounded cards with
no frame lines, big type, Rubik throughout) in the wallet palette (money green on green-black). It
replaced the blue "Ice" theme of 2026-11-30; the mobile-first structure from that round stays: under
860px the five sections are a fixed bottom tab bar, the seven range pills share one row, the header
keeps brand / live dot / Leap clock and folds the rest behind the ⚙ button, and tables show only the
columns that fit. The overview opens with the wallet card ("בקופה עכשיו"): balance, earnings since the
last withdrawal, and the 30-day balance line, which draws itself on every open or return to the app
(`components/WalletCard.tsx`; honours prefers-reduced-motion). Tokens are at the top of `src/styles.css`.
