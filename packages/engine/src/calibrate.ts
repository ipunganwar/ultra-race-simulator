// Calibration from recorded rides WITHOUT power: speed vs grade, speed decay over riding time (fatigue),
// short-stop allowance, long stops (sleep candidates), day vs night speed.
// Everything here is descriptive statistics on the rider's own files — weak evidence with few rides,
// and confounded (terrain, wind, heat, traffic, night and fatigue overlap). Outputs are suggestions only.
import { z } from "zod";
import { haversineM } from "./geo";
import type { GpxPoint } from "./gpx";
import { RHO_SEA_LEVEL, powerForSpeedW } from "./physics";
import { resample, smooth } from "./route";
import { isNight } from "./sun";

export const CalibrationOptionsSchema = z.object({
  /** Below this average speed an interval counts as stopped. */
  minMovingKmh: z.number().min(0.5).max(10).default(3),
  /** Stops at least this long are reported as long stops (sleep candidates) and excluded from the short-stop allowance. */
  longStopMin: z.number().min(10).max(600).default(60),
  /**
   * Recording gaps longer than this (minutes) with movement are split: distance ÷ the ride's median moving
   * speed is counted as riding, the rest as stopped. Handles paused recordings and heavily thinned GPX.
   */
  gapMin: z.number().min(1).max(120).default(10),
  /** Stop intervals separated by less than this much riding are merged into one stop (GPS drift at a café). */
  mergeStopGapS: z.number().min(0).max(600).default(120),
  /** |grade| below this counts as flat. */
  flatGradePct: z.number().min(0.2).max(3).default(1),
  binM: z.number().min(50).max(1000).default(100),
  smoothWindow: z.number().int().min(1).max(51).default(5),
});
export type CalibrationOptions = z.input<typeof CalibrationOptionsSchema>;

export interface StopEvent {
  startMs: number;
  durationS: number;
  atKm: number;
  /** Moving hours ridden before this stop. */
  afterMovingH: number;
  fromGap: boolean;
}
export interface GradeBin {
  lo: number;
  hi: number;
  distKm: number;
  movingS: number;
  /** Distance ÷ time (time-weighted mean). */
  kmh: number;
}
export interface HourBin {
  hour: number;
  kmh: number;
  movingS: number;
}
export interface RideStats {
  points: number;
  startMs: number;
  distanceKm: number;
  elapsedS: number;
  movingS: number;
  stoppedS: number;
  shortStopS: number;
  shortStopCount: number;
  longStops: StopEvent[];
  /** Short stops only (long stops excluded), minutes per 100 km. */
  shortStopMinPer100Km: number;
  gradeBins: GradeBin[];
  /** Flat-road speed per moving hour. */
  flatByHour: HourBin[];
  /** Weighted linear fit of flat speed vs moving hours. */
  flatFit: { interceptKmh: number; slopeKmhPerH: number; decayPctPerH: number };
  flatDayKmh: number;
  flatNightKmh: number;
  flatNightShare: number;
  gapCount: number;
}

export const GRADE_EDGES = [-Infinity, -6, -4, -2, -1, 1, 2, 4, 6, Infinity];

interface Interval {
  i: number;
  dt: number;
  dd: number;
  movingS: number;
  stopS: number;
  fromGap: boolean;
}

function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? NaN) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

/** Weighted least squares y = a + b·x. */
export function weightedLinearFit(x: number[], y: number[], w: number[]): { a: number; b: number } {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < x.length; i++) {
    const wi = w[i] ?? 0, xi = x[i] ?? 0, yi = y[i] ?? 0;
    sw += wi; sx += wi * xi; sy += wi * yi; sxx += wi * xi * xi; sxy += wi * xi * yi;
  }
  const den = sw * sxx - sx * sx;
  if (sw === 0 || Math.abs(den) < 1e-12) return { a: sw ? sy / sw : NaN, b: 0 };
  const b = (sw * sxy - sx * sy) / den;
  return { a: (sy - b * sx) / sw, b };
}

export function analyzeRideForCalibration(points: GpxPoint[], options: CalibrationOptions = {}): RideStats {
  const o = CalibrationOptionsSchema.parse(options);
  const pts = points.filter((p): p is GpxPoint & { time: number } => p.time !== undefined);
  if (pts.length < 10) throw new Error("Ride butuh timestamp di minimal 10 titik untuk kalibrasi.");
  const minMs = o.minMovingKmh / 3.6;

  // Pass 1: raw intervals and the ride's median moving speed (normal intervals only).
  const raw: { dt: number; dd: number }[] = [];
  const speeds: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as GpxPoint & { time: number };
    const b = pts[i] as GpxPoint & { time: number };
    const dt = (b.time - a.time) / 1000;
    const dd = haversineM(a.lat, a.lon, b.lat, b.lon);
    raw.push({ dt, dd });
    if (dt > 0 && dt <= o.gapMin * 60 && dd / dt >= minMs) speeds.push(dd / dt);
  }
  const vRef = median(speeds) || 20 / 3.6;

  // Pass 2: classify.
  const intervals: Interval[] = [];
  let gapCount = 0;
  raw.forEach(({ dt, dd }, k) => {
    if (dt <= 0) return;
    const v = dd / dt;
    if (v < minMs) intervals.push({ i: k + 1, dt, dd, movingS: 0, stopS: dt, fromGap: dt > o.gapMin * 60 });
    else if (dt > o.gapMin * 60) {
      gapCount++;
      const mv = Math.min(dt, dd / vRef);
      intervals.push({ i: k + 1, dt, dd, movingS: mv, stopS: dt - mv, fromGap: true });
    } else intervals.push({ i: k + 1, dt, dd, movingS: dt, stopS: 0, fromGap: false });
  });

  // Cumulative distance and moving time at each point.
  const cumD = new Array<number>(pts.length).fill(0);
  const cumM = new Array<number>(pts.length).fill(0);
  {
    let k = 0;
    for (let i = 1; i < pts.length; i++) {
      const r = raw[i - 1] as { dt: number; dd: number };
      cumD[i] = (cumD[i - 1] ?? 0) + r.dd;
      let mv = 0;
      const iv = intervals[k];
      if (iv && iv.i === i) {
        mv = iv.movingS;
        k++;
      }
      cumM[i] = (cumM[i - 1] ?? 0) + mv;
    }
  }

  // Stop events: merge stop time separated by little riding.
  const events: StopEvent[] = [];
  let cur: StopEvent | null = null;
  let ridingSince = 0;
  for (const iv of intervals) {
    if (iv.stopS > 0) {
      const at = pts[iv.i - 1] as GpxPoint & { time: number };
      if (cur && ridingSince <= o.mergeStopGapS) {
        cur.durationS += iv.stopS;
        cur.fromGap ||= iv.fromGap;
      } else {
        cur = { startMs: at.time, durationS: iv.stopS, atKm: (cumD[iv.i - 1] ?? 0) / 1000, afterMovingH: (cumM[iv.i - 1] ?? 0) / 3600, fromGap: iv.fromGap };
        events.push(cur);
      }
      ridingSince = iv.movingS; // gap intervals: the ridden part follows the stop
    } else ridingSince += iv.movingS;
  }
  const longStops = events.filter((e) => e.durationS >= o.longStopMin * 60);
  const short = events.filter((e) => e.durationS < o.longStopMin * 60);
  const shortStopS = short.reduce((s, e) => s + e.durationS, 0);

  const first = pts[0] as GpxPoint & { time: number };
  const last = pts[pts.length - 1] as GpxPoint & { time: number };
  const elapsedS = (last.time - first.time) / 1000;
  const movingS = cumM[cumM.length - 1] ?? 0;
  const distanceKm = (cumD[cumD.length - 1] ?? 0) / 1000;

  // Distance-resampled bins with moving time + elevation + time + position.
  const ele = fillEle(pts);
  const rs = resample(cumD, [cumM, ele, pts.map((p) => p.time), pts.map((p) => p.lat), pts.map((p) => p.lon)], o.binM);
  const [rM = [], rEle = [], rT = [], rLat = [], rLon = []] = rs.channels;
  const sEle = smooth(rEle, o.smoothWindow);
  const gb = GRADE_EDGES.slice(0, -1).map((lo, j) => ({ lo, hi: GRADE_EDGES[j + 1] ?? Infinity, distKm: 0, movingS: 0, kmh: NaN }));
  const hours = new Map<number, { d: number; t: number }>();
  let dayD = 0, dayT = 0, nightD = 0, nightT = 0;
  for (let j = 0; j < rs.dist.length - 1; j++) {
    const len = (rs.dist[j + 1] ?? 0) - (rs.dist[j] ?? 0);
    const dt = (rM[j + 1] ?? 0) - (rM[j] ?? 0);
    if (len <= 0 || dt <= 0) continue;
    const v = len / dt;
    if (v < minMs || v > 90 / 3.6) continue;
    const grade = Math.max(-25, Math.min(25, (((sEle[j + 1] ?? 0) - (sEle[j] ?? 0)) / len) * 100));
    const bin = gb.find((b) => grade >= b.lo && grade < b.hi);
    if (bin) {
      bin.distKm += len / 1000;
      bin.movingS += dt;
    }
    if (Math.abs(grade) < o.flatGradePct) {
      const h = Math.floor((rM[j] ?? 0) / 3600);
      const e = hours.get(h) ?? { d: 0, t: 0 };
      e.d += len;
      e.t += dt;
      hours.set(h, e);
      if (isNight(rT[j] ?? 0, rLat[j] ?? 0, rLon[j] ?? 0)) {
        nightD += len;
        nightT += dt;
      } else {
        dayD += len;
        dayT += dt;
      }
    }
  }
  for (const b of gb) b.kmh = b.movingS > 0 ? (b.distKm * 1000) / b.movingS * 3.6 : NaN;
  const flatByHour = [...hours.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, e]) => e.t >= 600) // at least 10 min of flat riding in that hour
    .map(([hour, e]) => ({ hour, kmh: (e.d / e.t) * 3.6, movingS: e.t }));
  const fit = weightedLinearFit(flatByHour.map((h) => h.hour + 0.5), flatByHour.map((h) => h.kmh), flatByHour.map((h) => h.movingS));

  return {
    points: pts.length,
    startMs: first.time,
    distanceKm,
    elapsedS,
    movingS,
    stoppedS: elapsedS - movingS,
    shortStopS,
    shortStopCount: short.length,
    longStops,
    shortStopMinPer100Km: distanceKm > 0 ? shortStopS / 60 / (distanceKm / 100) : 0,
    gradeBins: gb,
    flatByHour,
    flatFit: { interceptKmh: fit.a, slopeKmhPerH: fit.b, decayPctPerH: (-fit.b / fit.a) * 100 },
    flatDayKmh: dayT > 0 ? (dayD / dayT) * 3.6 : NaN,
    flatNightKmh: nightT > 0 ? (nightD / nightT) * 3.6 : NaN,
    flatNightShare: dayT + nightT > 0 ? nightT / (dayT + nightT) : 0,
    gapCount,
  };
}

function fillEle(pts: GpxPoint[]): number[] {
  const out = pts.map((p) => p.ele);
  let lastKnown = out.find((e) => e !== undefined) ?? 0;
  return out.map((e) => {
    if (e !== undefined) lastKnown = e;
    return lastKnown;
  });
}

/** d ln P / d ln v on flat road at speed v (how many % power one % of speed costs). */
export function powerSpeedElasticity(vKmh: number, massKg: number, cdA: number, crr: number): number {
  const p = (v: number) => powerForSpeedW(v / 3.6, { gradePct: 0, massKg, cdA, crr, rho: RHO_SEA_LEVEL, drivetrainEff: 0.975 });
  const eps = 0.01;
  return Math.log(p(vKmh * (1 + eps)) / p(vKmh)) / Math.log(1 + eps);
}

export interface SpeedModeCalibration {
  rides: number;
  flatSpeedKmh: number;
  /** Power-equivalent decay for the planner's fatigue model, %/riding hour. */
  fatigueDecayPctPerHour: number;
  /** Observed flat-speed decay, %/riding hour (before conversion). */
  speedDecayPctPerHour: number;
  stopMinPer100Km: number;
  /** null when no training ride had long stops. */
  sleepAfterRidingHours: number | null;
  sleepDurationMin: number | null;
  /** Night/day flat speed ratio, power-equivalent %, null without night riding. */
  nightPowerPct: number | null;
}

/**
 * Combine rides into speed-mode planner parameters. Weights: flat speed and decay by flat riding time,
 * stops by distance. Long stops: mean duration and mean riding hours between them (incl. from start).
 */
export function calibrateSpeedMode(stats: RideStats[], rider = { massKg: 93, cdA: 0.32, crr: 0.0045 }): SpeedModeCalibration {
  if (stats.length === 0) throw new Error("Butuh minimal 1 ride.");
  let w = 0, flat = 0, decay = 0;
  for (const s of stats) {
    const t = s.flatByHour.reduce((a, h) => a + h.movingS, 0);
    if (!Number.isFinite(s.flatFit.interceptKmh) || t === 0) continue;
    w += t;
    flat += t * s.flatFit.interceptKmh;
    decay += t * s.flatFit.decayPctPerH;
  }
  const flatSpeedKmh = flat / w;
  const speedDecay = decay / w;
  const e = powerSpeedElasticity(flatSpeedKmh, rider.massKg, rider.cdA, rider.crr);
  const km = stats.reduce((a, s) => a + s.distanceKm, 0);
  const shortMin = stats.reduce((a, s) => a + s.shortStopS / 60, 0);
  const longs = stats.flatMap((s) => s.longStops);
  const between: number[] = [];
  for (const s of stats) {
    let prev = 0;
    for (const l of s.longStops) {
      between.push(l.afterMovingH - prev);
      prev = l.afterMovingH;
    }
  }
  let dayT = 0, dayV = 0, nightT = 0, nightV = 0;
  for (const s of stats) {
    const flatT = s.flatByHour.reduce((a, h) => a + h.movingS, 0);
    if (Number.isFinite(s.flatNightKmh) && s.flatNightShare > 0) {
      nightT += flatT * s.flatNightShare;
      nightV += flatT * s.flatNightShare * s.flatNightKmh;
    }
    if (Number.isFinite(s.flatDayKmh)) {
      dayT += flatT * (1 - s.flatNightShare);
      dayV += flatT * (1 - s.flatNightShare) * s.flatDayKmh;
    }
  }
  const ratio = nightT > 0 && dayT > 0 ? nightV / nightT / (dayV / dayT) : NaN;
  return {
    rides: stats.length,
    flatSpeedKmh,
    speedDecayPctPerHour: speedDecay,
    fatigueDecayPctPerHour: Math.max(0, speedDecay * e),
    stopMinPer100Km: km > 0 ? shortMin / (km / 100) : 0,
    sleepAfterRidingHours: between.length ? between.reduce((a, b) => a + b, 0) / between.length : null,
    sleepDurationMin: longs.length ? longs.reduce((a, l) => a + l.durationS, 0) / longs.length / 60 : null,
    nightPowerPct: Number.isFinite(ratio) ? Math.min(100, 100 * ratio ** e) : null,
  };
}
