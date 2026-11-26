// FIT (Garmin/Wahoo/etc. binary) → the same track shape as parseGpx. Decoder: ./fitDecode (own, see why there).
import { decodeFit } from "./fitDecode";
import type { GpxPoint, TrackParseResult } from "./gpx";

export interface FitParseLimits {
  maxBytes: number;
  /** Max record messages accepted (1 Hz ≈ 86,400 per day of riding). */
  maxRecords: number;
}
// Placeholder limits: a 1,500 km / 5-day 1 Hz recording is ~450k records (a 217 km ride was 5 MB).
export const DEFAULT_FIT_LIMITS: FitParseLimits = { maxBytes: 100 * 1024 * 1024, maxRecords: 2_000_000 };

export class FitError extends Error {
  override readonly name = "FitError";
}

/** FIT files carry ".FIT" at byte offset 8 of the header. */
export function isFit(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && bytes[8] === 0x2e && bytes[9] === 0x46 && bytes[10] === 0x49 && bytes[11] === 0x54;
}

const okCoord = (lat: number | undefined, lon: number | undefined): boolean =>
  lat !== undefined && lon !== undefined && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

export function parseFit(bytes: Uint8Array, limits: FitParseLimits = DEFAULT_FIT_LIMITS): TrackParseResult {
  if (bytes.byteLength > limits.maxBytes) throw new FitError(`File terlalu besar (${bytes.byteLength} byte, maksimum ${limits.maxBytes}).`);
  if (!isFit(bytes)) throw new FitError("Bukan file FIT (header tidak valid).");
  let d;
  try {
    d = decodeFit(bytes, { maxRecords: limits.maxRecords });
  } catch (e) {
    throw new FitError(e instanceof Error ? e.message : String(e));
  }
  const warnings = [...d.warnings];
  const points: GpxPoint[] = [];
  let noPos = 0;
  for (const r of d.records) {
    if (!okCoord(r.lat, r.lon)) {
      noPos++;
      continue;
    }
    const p: GpxPoint = { lat: r.lat as number, lon: r.lon as number };
    if (r.altitudeM !== undefined) p.ele = r.altitudeM;
    if (r.distanceM !== undefined && Number.isFinite(r.distanceM) && r.distanceM >= 0) p.distM = r.distanceM;
    if (r.timestampMs !== undefined) p.time = r.timestampMs;
    if (r.powerW !== undefined && r.powerW < 3000) p.powerW = r.powerW;
    points.push(p);
  }
  if (noPos > 0) warnings.push(`${noPos} record tanpa posisi GPS dilewati.`);
  if (points.length < 2) throw new FitError("FIT butuh minimal 2 record dengan posisi GPS (file indoor/trainer tidak bisa dipakai).");
  const missingEle = points.filter((p) => p.ele === undefined).length;
  if (missingEle > 0) warnings.push(`${missingEle} dari ${points.length} titik tidak punya elevasi.`);
  const waypoints = d.coursePoints
    .filter((c) => okCoord(c.lat, c.lon))
    .map((c) => {
      const w: GpxPoint & { name?: string } = { lat: c.lat as number, lon: c.lon as number };
      if (c.name) w.name = c.name;
      return w;
    });
  return { points, waypoints, source: "fit", warnings };
}
