/** Metres per degree of latitude for the engine's Earth radius. */
export const M_PER_DEG_LAT = (2 * Math.PI * 6_371_008.8) / 360;

export interface ProfilePoint {
  distM: number;
  eleM: number;
}

/** Build a synthetic GPX along a meridian from an elevation profile function. */
export function syntheticGpx(totalM: number, stepM: number, ele: (d: number) => number): string {
  const pts: string[] = [];
  for (let d = 0; d <= totalM; d += stepM) {
    const lat = d / M_PER_DEG_LAT;
    pts.push(`<trkpt lat="${lat.toFixed(7)}" lon="0"><ele>${ele(d).toFixed(2)}</ele></trkpt>`);
  }
  return `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>${pts.join("")}</trkseg></trk></gpx>`;
}

/** 10 km flat, 10 km climb at 5% (to 500 m), 10 km descent back to 0, with ±1 m deterministic noise. */
export const hillyProfile = (d: number): number => {
  const noise = Math.sin(d / 37) * 1;
  if (d <= 10_000) return noise;
  if (d <= 20_000) return (d - 10_000) * 0.05 + noise;
  return Math.max(0, 500 - (d - 20_000) * 0.05) + noise;
};

import { airDensity, cappedSpeedMs } from "../physics";

export interface SyntheticRideOptions {
  totalM: number;
  stepM: number;
  ele: (d: number) => number;
  powerW: number;
  massKg: number;
  cdA: number;
  crr: number;
  /** Insert a stop (same position, time advances) at this distance. */
  stopAtM?: number;
  stopS?: number;
  startIso?: string;
}

/**
 * Synthetic *recorded* ride: speeds come from the engine's own physics at constant power,
 * so a back-test should reproduce the moving time closely (validates plumbing, not physics).
 */
export function syntheticRideGpx(o: SyntheticRideOptions): { xml: string; movingTimeS: number } {
  let t = Date.parse(o.startIso ?? "2026-01-10T22:00:00Z");
  let movingTimeS = 0;
  const pts: string[] = [];
  const pt = (d: number): string =>
    `<trkpt lat="${(d / M_PER_DEG_LAT).toFixed(7)}" lon="0"><ele>${o.ele(d).toFixed(2)}</ele>` +
    `<time>${new Date(t).toISOString()}</time><extensions><power>${o.powerW}</power></extensions></trkpt>`;
  pts.push(pt(0));
  let stopped = false;
  for (let d = o.stepM; d <= o.totalM; d += o.stepM) {
    const grade = ((o.ele(d) - o.ele(d - o.stepM)) / o.stepM) * 100;
    const v = cappedSpeedMs(
      { powerW: o.powerW, gradePct: grade, massKg: o.massKg, cdA: o.cdA, crr: o.crr, rho: airDensity(o.ele(d)), drivetrainEff: 0.975 },
      60,
      5,
    );
    const dt = o.stepM / v;
    t += dt * 1000;
    movingTimeS += dt;
    pts.push(pt(d));
    if (!stopped && o.stopAtM !== undefined && d >= o.stopAtM) {
      stopped = true;
      t += (o.stopS ?? 0) * 1000;
      pts.push(pt(d));
    }
  }
  return {
    xml: `<?xml version="1.0"?><gpx version="1.1" creator="urs-synthetic"><trk><name>Synthetic ride</name><trkseg>${pts.join("\n")}</trkseg></trk></gpx>`,
    movingTimeS,
  };
}

/** Clean hilly profile (no noise): 10 km flat, 10 km at 5%, 10 km at −5%. */
export const cleanHillyProfile = (d: number): number => {
  if (d <= 10_000) return 0;
  if (d <= 20_000) return (d - 10_000) * 0.05;
  return Math.max(0, 500 - (d - 20_000) * 0.05);
};

/**
 * 60 km route heading north from Jakarta-ish coordinates with rolling hills and waypoints:
 * CP1 at 20 km (30 m off-route), CP2 at 45 km, "Finish" at the end, and "Jauh" ~50 km away (should be skipped).
 */
export function routeCheckpointsGpx(): string {
  const lat0 = -6.2;
  const lon0 = 106.8;
  const latAt = (d: number): number => lat0 + d / M_PER_DEG_LAT;
  const pts: string[] = [];
  for (let d = 0; d <= 60_000; d += 100) {
    const ele = 100 + 40 * Math.sin(d / 4000);
    pts.push(`<trkpt lat="${latAt(d).toFixed(7)}" lon="${lon0}"><ele>${ele.toFixed(1)}</ele></trkpt>`);
  }
  const lonOffset = (m: number): number => m / (M_PER_DEG_LAT * Math.cos(lat0 * (Math.PI / 180)));
  const wpt = (lat: number, lon: number, name: string): string =>
    `<wpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><name>${name}</name></wpt>`;
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="urs-fixture" xmlns="http://www.topografix.com/GPX/1/1">`,
    `<metadata><name>Route Checkpoints 60K</name></metadata>`,
    wpt(latAt(45_000), lon0, "CP2 Puncak"),
    wpt(latAt(20_000), lon0 + lonOffset(30), "CP1 Bogor"),
    wpt(latAt(60_000), lon0, "Finish"),
    wpt(lat0, lon0 + lonOffset(50_000), "Jauh"),
    `<trk><name>Route Checkpoints 60K</name><trkseg>`,
    pts.join("\n"),
    `</trkseg></trk></gpx>`,
  ].join("\n");
}
