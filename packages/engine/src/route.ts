import { z } from "zod";
import { haversineM } from "./geo";
import type { GpxPoint } from "./gpx";

export const RouteOptionsSchema = z.object({
  /** Resample spacing in metres. Starting value, tune later. */
  stepM: z.number().min(10).max(1000).default(100),
  /** Moving-average window (number of resampled points, odd). TopoFusion cites width 5 as typical. */
  smoothWindow: z.number().int().min(1).max(51).default(5),
  /** Ascent hysteresis dead band in metres (sources cite a few metres up to ~10 m). */
  ascentThresholdM: z.number().min(0).max(50).default(5),
  /** Clamp grades to a plausible range (placeholder). */
  maxAbsGradePct: z.number().min(1).max(50).default(25),
});
export type RouteOptions = z.input<typeof RouteOptionsSchema>;

export interface RouteSegment {
  startM: number;
  endM: number;
  /** Position at segment start (interpolated on the resampled line). */
  lat: number;
  lon: number;
  /** Elevation at segment start, after smoothing. */
  eleM: number;
  gradePct: number;
}

export interface Route {
  distanceM: number;
  /** Final point of the route (segments only carry their start positions). */
  endLat?: number;
  endLon?: number;
  ascentM: number;
  descentM: number;
  segments: RouteSegment[];
  warnings: string[];
}

/** Fill missing elevations by linear interpolation along distance; 0 if none exists. */
function fillElevation(dist: number[], ele: (number | undefined)[], warnings: string[]): number[] {
  const n = ele.length;
  const prev: number[] = new Array<number>(n).fill(-1);
  const next: number[] = new Array<number>(n).fill(-1);
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (ele[i] !== undefined) last = i;
    prev[i] = last;
  }
  last = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (ele[i] !== undefined) last = i;
    next[i] = last;
  }
  if (last === -1) {
    warnings.push("Tidak ada data elevasi; rute dianggap datar (0 m).");
    return ele.map(() => 0);
  }
  return ele.map((e, i) => {
    if (e !== undefined) return e;
    const a = prev[i] ?? -1;
    const b = next[i] ?? -1;
    const ea = a >= 0 ? ele[a] : undefined;
    const eb = b >= 0 ? ele[b] : undefined;
    if (ea === undefined) return eb ?? 0;
    if (eb === undefined) return ea;
    const da = dist[a] ?? 0;
    const db = dist[b] ?? da;
    const t = db === da ? 0 : ((dist[i] ?? da) - da) / (db - da);
    return ea + t * (eb - ea);
  });
}

/** Resample channels (e.g. elevation, lat, lon) defined at cumulative distances to a fixed spacing. */
export function resample(dist: number[], channels: number[][], stepM: number): { dist: number[]; channels: number[][] } {
  const total = dist[dist.length - 1] ?? 0;
  const outD: number[] = [];
  const outC: number[][] = channels.map(() => []);
  let j = 0;
  const push = (d: number): void => {
    while (j < dist.length - 2 && (dist[j + 1] ?? 0) < d) j++;
    const d0 = dist[j] ?? 0;
    const d1 = dist[j + 1] ?? d0;
    const t = d1 === d0 ? 0 : Math.min(1, Math.max(0, (d - d0) / (d1 - d0)));
    outD.push(d);
    channels.forEach((ch, c) => {
      const v0 = ch[j] ?? 0;
      const v1 = ch[j + 1] ?? v0;
      outC[c]?.push(v0 + t * (v1 - v0));
    });
  };
  for (let d = 0; d < total; d += stepM) push(d);
  push(total);
  return { dist: outD, channels: outC };
}

/** Centered moving average with shrinking window at the edges. */
export function smooth(values: number[], window: number): number[] {
  const half = Math.floor(window / 2);
  if (half === 0) return values.slice();
  return values.map((_, i) => {
    const lo = Math.max(0, i - half);
    const hi = Math.min(values.length - 1, i + half);
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += values[k] ?? 0;
    return sum / (hi - lo + 1);
  });
}

/** Total ascent/descent with a hysteresis dead band so noise isn't counted as climbing. */
export function ascentDescent(ele: number[], thresholdM: number): { ascentM: number; descentM: number } {
  let ascentM = 0;
  let descentM = 0;
  let ref = ele[0] ?? 0;
  for (const e of ele) {
    const diff = e - ref;
    if (diff >= thresholdM) {
      ascentM += diff;
      ref = e;
    } else if (diff <= -thresholdM) {
      descentM -= diff;
      ref = e;
    }
  }
  return { ascentM, descentM };
}

/** GPX points → resampled, smoothed route segments with grade. */
export function buildRoute(points: GpxPoint[], options: RouteOptions = {}): Route {
  const opts = RouteOptionsSchema.parse(options);
  if (points.length < 2) throw new Error("Route butuh minimal 2 titik.");
  const warnings: string[] = [];

  const dist: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    dist.push((dist[i - 1] ?? 0) + haversineM(a.lat, a.lon, b.lat, b.lon));
  }
  const total = dist[dist.length - 1] ?? 0;
  if (total <= 0) throw new Error("Panjang route 0 m.");

  const rawEle = fillElevation(dist, points.map((p) => p.ele), warnings);
  const rs = resample(dist, [rawEle, points.map((p) => p.lat), points.map((p) => p.lon)], opts.stepM);
  const [rsEle = [], rsLat = [], rsLon = []] = rs.channels;
  const ele = smooth(rsEle, opts.smoothWindow);
  const { ascentM, descentM } = ascentDescent(ele, opts.ascentThresholdM);

  const segments: RouteSegment[] = [];
  for (let i = 0; i < rs.dist.length - 1; i++) {
    const startM = rs.dist[i] ?? 0;
    const endM = rs.dist[i + 1] ?? startM;
    const len = endM - startM;
    if (len <= 0) continue;
    const e0 = ele[i] ?? 0;
    const e1 = ele[i + 1] ?? e0;
    const raw = ((e1 - e0) / len) * 100;
    const gradePct = Math.max(-opts.maxAbsGradePct, Math.min(opts.maxAbsGradePct, raw));
    segments.push({ startM, endM, lat: rsLat[i] ?? 0, lon: rsLon[i] ?? 0, eleM: e0, gradePct });
  }
  const lastPt = points[points.length - 1];
  const route: Route = { distanceM: total, ascentM, descentM, segments, warnings };
  if (lastPt) {
    route.endLat = lastPt.lat;
    route.endLon = lastPt.lon;
  }
  return route;
}
