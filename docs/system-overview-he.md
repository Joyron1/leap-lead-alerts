# Leap Lead Alerts – מסמך מערכת (עדכני ל-24/12/2026)

## רכיבים
| רכיב | איפה | תפקיד |
|---|---|---|
| תוסף WordPress `leap-lead-alerts` (v1.2, Network Active) | האתרים snaploans.cash | תופס את תשובת Leap בדפדפן של הגולש ושולח פינג ללא פרטים אישיים ל-`lead-alert` (שניות) |
| Edge Function `lead-alert` | Supabase / leap-lead-alerts | מקבל את הפינג מהאתר, מאמת את הליד מול Leap ורק אז שולח התראת טלגרם עם הסכום של Leap |
| Edge Function `leap-sync` (כל דקה) | Supabase | קורא את הלידים מה-API של Leap (LEAP_LOGIN_KEY), משלים חסרים, מתקן סכומים וסטטוסים, ושולח שוב הודעה שלא הגיעה לטלגרם. Leap = מקור האמת |
| Edge Function `daily-summary` | Supabase | סיכום יומי 10:00 שעון ישראל (אחרי סנכרון), פקודות בוט: /summary /today /week /month /top /domain /state /day /help |
| טבלה `leap_leads` | Supabase | לוג כל הלידים (ללא פרטים אישיים): מזהה, דומיין, state, סטטוס, payout, סכום מבוקש, מקור (xhr/hook/leap-sync) |
| `app_secrets` | Supabase | cron_key, טוקן זמני של Leap, מצב הסנכרון |

## Secrets (Edge Functions → Secrets)
TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, LEAP_LOGIN_KEY. (הרשימה המלאה ב-.env.example)

## תזמונים (pg_cron, UTC)
- `leap_sync_1min` – כל דקה
- `daily_summary_0700utc` + `daily_summary_0800utc` – הפונקציה שולחת רק כשהשעה בישראל היא 10:00

## תחזוקה
- החלפת Login Key ב-Leap: לעדכן LEAP_LOGIN_KEY ב-Supabase. הבוט מתריע אחרי 5 כשלים ברצף.
- השלמת היסטוריה בשקט: `{"from":"YYYY-MM-DD","till":"YYYY-MM-DD","alert":false}` (Leap שומרים כ-92 יום).
- פריסה: `scripts/deploy.sh leap-sync`. לפני כן: `node supabase/tests/leads.test.mjs`.
