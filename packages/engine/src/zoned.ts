// Wall-clock ↔ instant conversion for an IANA time zone, using only Intl (no tz database shipped).
// Works in browsers, Web Workers and Node (full ICU is the default since Node 13).

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** True if `tz` is an IANA zone name this runtime knows (e.g. "Asia/Jakarta", "UTC"). */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The runtime's own zone (browser = user's device zone). */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Wall-clock fields of an instant in `tz`, as if they were UTC (ms). */
function wallAsUtcMs(epochMs: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const x of partsFormatter(tz).formatToParts(new Date(epochMs))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return Date.UTC(p["year"] ?? 1970, (p["month"] ?? 1) - 1, p["day"] ?? 1, p["hour"] ?? 0, p["minute"] ?? 0, p["second"] ?? 0);
}

/** UTC offset of `tz` at an instant, in ms (e.g. +7 h for Asia/Jakarta). */
export function tzOffsetMs(epochMs: number, tz: string): number {
  const whole = Math.floor(epochMs / 1000) * 1000; // Intl drops milliseconds
  return wallAsUtcMs(whole, tz) - whole;
}

export interface ZonedResult {
  epochMs: number;
  /**
   * "gap": the wall time does not exist (DST spring-forward); shifted forward by the gap, like
   * Temporal's "compatible" disambiguation. "overlap": it exists twice (fall-back); the earlier
   * instant is used.
   */
  adjusted?: "gap" | "overlap";
}

/** Parse `YYYY-MM-DDTHH:mm` as wall-clock time in `tz`. Returns NaN epoch for malformed input. */
export function zonedLocalToEpoch(local: string, tz: string): ZonedResult {
  const m = LOCAL_RE.exec(local);
  if (!m) return { epochMs: NaN };
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (!Number.isFinite(wall)) return { epochMs: NaN };
  // Offsets a day either side bracket any single transition near this wall time.
  const before = tzOffsetMs(wall - 86_400_000, tz);
  const after = tzOffsetMs(wall + 86_400_000, tz);
  const valid = [...new Set([before, after])]
    .map((o) => wall - o)
    .filter((t) => wallAsUtcMs(t, tz) === wall)
    .sort((a, b) => a - b);
  const first = valid[0];
  if (first !== undefined) return valid.length > 1 ? { epochMs: first, adjusted: "overlap" } : { epochMs: first };
  // Gap: interpret with the pre-transition offset → lands after the gap.
  return { epochMs: wall - before, adjusted: "gap" };
}

/** Instant → `YYYY-MM-DDTHH:mm` wall-clock in `tz`. */
export function epochToZonedLocal(epochMs: number, tz: string): string {
  const d = new Date(wallAsUtcMs(Math.floor(epochMs / 60_000) * 60_000, tz));
  return d.toISOString().slice(0, 16);
}

/** "UTC+7", "UTC−4", "UTC+5:45" for display. */
export function fmtUtcOffset(epochMs: number, tz: string): string {
  const min = Math.round(tzOffsetMs(epochMs, tz) / 60_000);
  const sign = min < 0 ? "−" : "+";
  const a = Math.abs(min);
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, "0")}` : ""}`;
}
