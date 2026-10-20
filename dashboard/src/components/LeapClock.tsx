import { useEffect, useState } from "react";
import { israelClock, leapClock, leapWeekday } from "../lib/time";

// Live clock in Leap's time zone (America/Los_Angeles), ticking every second, with Israel time beside it.
// Leap's report day starts at midnight on this clock (10:00 in Israel).
export function LeapClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="leap-clock" title="שעון Leap Theory (קליפורניה). היום של Leap מתחלף בחצות לפי השעון הזה.">
      <span className="lc-label">שעון Leap</span>
      <span className="lc-time num">{leapClock(now)}</span>
      <span className="lc-day">{leapWeekday(now)}</span>
      <span className="lc-il muted">ישראל <span className="num">{israelClock(now)}</span></span>
    </div>
  );
}
