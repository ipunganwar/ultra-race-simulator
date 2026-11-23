import { describe, expect, it } from "vitest";
import { analyzeRideForCalibration, calibrateSpeedMode, powerSpeedElasticity, weightedLinearFit } from "../calibrate";
import type { GpxPoint } from "../gpx";

const M_PER_DEG = 111_195;
/**
 * Synthetic ride heading north on flat ground (unless `ele` given). Speed = v0·(1 − decay·h) in km/h,
 * h = riding hours. `stops`: [atMovingH, minutes, gap?] — a gap stop has no points in between.
 */
function ride(o: { hours: number; v0: number; decayPerH?: number; stops?: [number, number, boolean?][]; dtS?: number; startMs?: number; ele?: (d: number) => number }): GpxPoint[] {
  const dt = o.dtS ?? 10;
  const pts: GpxPoint[] = [];
  let t = o.startMs ?? Date.UTC(2026, 5, 1, 0, 0); // 07:00 WIB, daylight at lat −6
  let d = 0;
  let moving = 0;
  const stops = [...(o.stops ?? [])].sort((a, b) => a[0] - b[0]);
  const push = () => pts.push({ lat: -6.2 + d / M_PER_DEG, lon: 106.8, ele: o.ele ? o.ele(d) : 50, time: t });
  push();
  while (moving < o.hours * 3600) {
    const next = stops[0];
    if (next && moving >= next[0] * 3600) {
      stops.shift();
      if (next[2]) t += next[1] * 60_000;
      else for (let s = 0; s < next[1] * 60; s += dt) {
        t += dt * 1000;
        push();
      }
      if (next[2]) push();
      continue;
    }
    const v = (o.v0 * (1 - (o.decayPerH ?? 0) * (moving / 3600))) / 3.6;
    d += v * dt;
    t += dt * 1000;
    moving += dt;
    push();
  }
  return pts;
}

describe("weightedLinearFit", () => {
  it("recovers a line and respects weights", () => {
    expect(weightedLinearFit([0, 1, 2], [1, 3, 5], [1, 1, 1])).toEqual({ a: 1, b: 2 });
    const f = weightedLinearFit([0, 1, 2], [0, 0, 10], [1, 1, 0]);
    expect(f.a).toBeCloseTo(0, 9);
    expect(f.b).toBeCloseTo(0, 9);
  });
});

describe("analyzeRideForCalibration", () => {
  it("moving/stopped split, short vs long stops, stops/100 km", () => {
    const s = analyzeRideForCalibration(ride({ hours: 6, v0: 24, stops: [[2, 20], [4, 90]] }));
    expect(s.movingS / 3600).toBeCloseTo(6, 1);
    expect(s.distanceKm).toBeCloseTo(144, 0);
    expect(s.shortStopCount).toBe(1);
    expect(s.shortStopS / 60).toBeCloseTo(20, 0);
    expect(s.longStops).toHaveLength(1);
    expect((s.longStops[0]?.durationS ?? NaN) / 60).toBeCloseTo(90, 0);
    expect(s.longStops[0]?.afterMovingH).toBeCloseTo(4, 1);
    expect(s.longStops[0]?.atKm).toBeCloseTo(96, 0);
    expect(s.shortStopMinPer100Km).toBeCloseTo(20 / 1.44, 0);
  });

  it("recording gaps: a pause in place is a stop; a gap with movement is split at the median speed", () => {
    const s = analyzeRideForCalibration(ride({ hours: 4, v0: 20, stops: [[2, 300, true]] }));
    expect(s.longStops[0]?.fromGap).toBe(true);
    expect((s.longStops[0]?.durationS ?? NaN) / 60).toBeCloseTo(300, 0);
    // Thin a ride so one interval spans 30 min of riding: it must count as ~30 min moving, not a stop.
    const pts = ride({ hours: 2, v0: 20 });
    const thinned = [...pts.slice(0, 200), ...pts.slice(380)];
    const t = analyzeRideForCalibration(thinned);
    expect(t.gapCount).toBe(1);
    expect(t.movingS / 3600).toBeCloseTo(2, 1);
    expect(t.longStops).toHaveLength(0);
  });

  it("flat speed decay over riding hours", () => {
    const s = analyzeRideForCalibration(ride({ hours: 10, v0: 25, decayPerH: 0.01 }));
    expect(s.flatFit.interceptKmh).toBeCloseTo(25, 0);
    expect(s.flatFit.decayPctPerH).toBeCloseTo(1, 0);
  });

  it("speed vs grade bins see slower climbs", () => {
    // 2 km up at 3 %, 2 km down, repeated; speed set by grade.
    const pts: GpxPoint[] = [];
    let t = Date.UTC(2026, 5, 1, 1);
    for (let d = 0; d <= 40_000; d += 20) {
      const up = Math.floor(d / 2000) % 2 === 0;
      const eleAt = (x: number) => (Math.floor(x / 2000) % 2 === 0 ? (x % 2000) * 0.03 : 60 - (x % 2000) * 0.03);
      pts.push({ lat: -6.2 + d / M_PER_DEG, lon: 106.8, ele: eleAt(d), time: t });
      t += (20 / ((up ? 12 : 35) / 3.6)) * 1000;
    }
    const s = analyzeRideForCalibration(pts, { smoothWindow: 1 });
    const bin = (lo: number) => s.gradeBins.find((b) => b.lo === lo)?.kmh ?? NaN;
    expect(bin(2)).toBeCloseTo(12, 0);
    expect(bin(-4)).toBeCloseTo(35, 0);
  });

  it("needs timestamps", () => {
    expect(() => analyzeRideForCalibration([{ lat: 0, lon: 0 }, { lat: 1, lon: 0 }])).toThrow(/timestamp/);
  });
});

describe("calibrateSpeedMode", () => {
  it("combines rides: flat speed, decay→power, stops, sleep spacing", () => {
    const a = analyzeRideForCalibration(ride({ hours: 8, v0: 24, decayPerH: 0.01, stops: [[3, 30]] }));
    const b = analyzeRideForCalibration(ride({ hours: 20, v0: 24, decayPerH: 0.01, stops: [[10, 360, true], [5, 30]] }));
    const c = calibrateSpeedMode([a, b]);
    expect(c.flatSpeedKmh).toBeCloseTo(24, 0);
    expect(c.speedDecayPctPerHour).toBeCloseTo(1, 0);
    const e = powerSpeedElasticity(c.flatSpeedKmh, 93, 0.32, 0.0045);
    expect(e).toBeGreaterThan(2); // aero-dominated: power ∝ v^~2.4 here
    expect(e).toBeLessThan(3);
    expect(c.fatigueDecayPctPerHour).toBeCloseTo(c.speedDecayPctPerHour * e, 6);
    expect(c.sleepAfterRidingHours).toBeCloseTo(10, 0);
    expect(c.sleepDurationMin).toBeCloseTo(360, 0);
    expect(c.stopMinPer100Km).toBeCloseTo((60 / (a.distanceKm + b.distanceKm)) * 100, 0);
  });
  it("no long stops → no sleep suggestion", () => {
    const c = calibrateSpeedMode([analyzeRideForCalibration(ride({ hours: 3, v0: 22 }))]);
    expect(c.sleepAfterRidingHours).toBeNull();
    expect(c.sleepDurationMin).toBeNull();
  });
});
