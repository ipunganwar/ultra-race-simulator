import { hostTimeZone, zonedLocalToEpoch } from "@urs/engine";

/** Duration as "3j 05m", or "21m" when under an hour. */
export function fmtDuration(s: number): string {
  if (!Number.isFinite(s)) return "-";
  const sign = s < 0 ? "−" : "";
  const a = Math.abs(s);
  let h = Math.floor(a / 3600);
  let m = Math.round((a % 3600) / 60);
  if (m === 60) {
    h += 1;
    m = 0;
  }
  // Under an hour: "21m" instead of "0j 21m".
  return h === 0 ? `${sign}${m}m` : `${sign}${h}j ${String(m).padStart(2, "0")}m`;
}

const fmts = new Map<string, { clock: Intl.DateTimeFormat; time: Intl.DateTimeFormat }>();
function formatters(tz: string) {
  let f = fmts.get(tz);
  if (!f) {
    f = {
      clock: new Intl.DateTimeFormat("id-ID", { timeZone: tz, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }),
      time: new Intl.DateTimeFormat("id-ID", { timeZone: tz, hour: "2-digit", minute: "2-digit" }),
    };
    fmts.set(tz, f);
  }
  return f;
}

/** Event zone, falling back to this device's zone when unset. */
export const zoneOf = (tz: string): string => tz || hostTimeZone();

/** Local start (`YYYY-MM-DDTHH:mm`, wall clock in the event zone) → epoch ms, or NaN. */
export const startMs = (startLocal: string, tz: string): number => (startLocal ? zonedLocalToEpoch(startLocal, zoneOf(tz)).epochMs : NaN);

/** Formatter for "seconds after start": clock time in the event zone when a start is set, otherwise "+duration". */
export function makeWhen(startLocal: string, tz: string): (elapsedS: number) => string {
  const start = startMs(startLocal, tz);
  const f = formatters(zoneOf(tz)).clock;
  return Number.isFinite(start)
    ? (s: number) => (Number.isFinite(s) ? f.format(new Date(start + s * 1000)) : "-")
    : (s: number) => `+${fmtDuration(s)}`;
}

export const fmtClock = (ms: number | null, tz: string): string => (ms === null ? "-" : formatters(zoneOf(tz)).time.format(new Date(ms)));
