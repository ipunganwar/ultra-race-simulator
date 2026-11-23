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
  return `${sign}${h}j ${String(m).padStart(2, "0")}m`;
}

const clockFmt = new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const timeFmt = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" });

/** Local start (`YYYY-MM-DDTHH:mm`, parsed in the browser's time zone) → epoch ms, or NaN. */
export const startMs = (startLocal: string): number => (startLocal ? new Date(startLocal).getTime() : NaN);

/** Formatter for "seconds after start": clock time when a start is set, otherwise "+duration". */
export function makeWhen(startLocal: string): (elapsedS: number) => string {
  const start = startMs(startLocal);
  return Number.isFinite(start)
    ? (s: number) => (Number.isFinite(s) ? clockFmt.format(new Date(start + s * 1000)) : "-")
    : (s: number) => `+${fmtDuration(s)}`;
}

export const fmtClock = (ms: number | null): string => (ms === null ? "-" : timeFmt.format(new Date(ms)));
