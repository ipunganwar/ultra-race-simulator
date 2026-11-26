import { describe, expect, it } from "vitest";
import { analyzeRide, backtestRide, normalizedPower } from "../backtest";
import { parseGpx } from "../gpx";
import ride from "./fixtures/ride-power-ext.gpx?raw";
import { cleanHillyProfile, syntheticRideGpx } from "./helpers";

describe("GPX time + power extensions", () => {
  it("reads <time>, <power> and <pwr:PowerInWatts>", () => {
    const { points } = parseGpx(ride);
    expect(points[0]?.time).toBe(Date.parse("2026-01-10T22:00:00Z"));
    expect(points.map((p) => p.powerW)).toEqual([200, 100, undefined, 300]);
  });
});

describe("analyzeRide", () => {
  it("excludes stopped intervals and averages power over moving time", () => {
    const a = analyzeRide(parseGpx(ride).points);
    expect(a.elapsedTimeS).toBe(340);
    expect(a.movingTimeS).toBe(40); // the 5-minute stop is excluded
    expect(a.avgPowerW).toBe(200); // (100×20 + 300×20) / 40
    expect(a.powerCoverage).toBe(1);
  });

  it("throws without timestamps", () => {
    expect(() => analyzeRide([{ lat: 0, lon: 0 }, { lat: 0.01, lon: 0 }])).toThrow(/timestamp/);
  });

  it("caps long recording gaps so they do not inflate moving time or NP", () => {
    const t0 = Date.parse("2026-01-10T06:00:00Z");
    const a = analyzeRide([
      { lat: 0, lon: 0, time: t0, powerW: 200 },
      { lat: 0.001, lon: 0, time: t0 + 15_000, powerW: 200 }, // 15 s moving (~26 km/h)
      { lat: 0.02, lon: 0, time: t0 + 615_000, powerW: 350 }, // 600 s gap (> maxGapS 30 s) → excluded
    ]);
    expect(a.movingTimeS).toBe(15);
    expect(a.avgPowerW).toBeCloseTo(200, 6);
  });
});

describe("normalizedPower", () => {
  it("equals average for constant power and exceeds it for variable power", () => {
    expect(normalizedPower(new Array<number>(120).fill(200))).toBeCloseTo(200, 6);
    const variable = Array.from({ length: 600 }, (_, i) => (Math.floor(i / 60) % 2 === 0 ? 100 : 300));
    expect(normalizedPower(variable)).toBeGreaterThan(200);
  });
});

describe("backtestRide (end-to-end on a synthetic recorded ride)", () => {
  const rideOpts = { totalM: 30_000, stepM: 50, ele: cleanHillyProfile, powerW: 180, massKg: 85, cdA: 0.32, crr: 0.0045 };
  const { xml, movingTimeS } = syntheticRideGpx({ ...rideOpts, stopAtM: 15_000, stopS: 900 });
  const points = parseGpx(xml).points;

  it("recovers actual moving time (stop excluded) and the ride's power", () => {
    const a = analyzeRide(points);
    expect(a.movingTimeS).toBeCloseTo(movingTimeS, 0);
    expect(a.elapsedTimeS).toBeCloseTo(movingTimeS + 900, 0);
    expect(a.avgPowerW).toBeCloseTo(180, 6);
  });

  it("predicts moving time within 2% when the model matches the rider", () => {
    const r = backtestRide(points, { massKg: 85, cdA: 0.32, crr: 0.0045 });
    expect(r.powerSource).toBe("avg");
    expect(Math.abs(r.errorPct)).toBeLessThan(2);
  });

  it("a wrong CdA shows up as error (too slow with higher drag)", () => {
    const r = backtestRide(points, { massKg: 85, cdA: 0.4, crr: 0.0045 });
    expect(r.errorPct).toBeGreaterThan(3);
  });

  it("requires --power when the file has no power data", () => {
    const noPower = points.map(({ powerW: _p, ...rest }) => rest);
    expect(() => backtestRide(noPower, { massKg: 85 })).toThrow(/power/);
    expect(backtestRide(noPower, { massKg: 85, powerW: 180 }).powerSource).toBe("override");
  });
});

describe("backtestRide speed mode (no power)", () => {
  it("uses the flat-speed equivalent power and predicts elapsed time with stops", () => {
    const { xml } = syntheticRideGpx({ totalM: 30_000, stepM: 50, ele: cleanHillyProfile, powerW: 180, massKg: 85, cdA: 0.32, crr: 0.0045 });
    const pts = parseGpx(xml).points.map(({ powerW: _drop, ...p }) => p); // a ride without a power meter
    expect(() => backtestRide(pts, { massKg: 85 })).toThrow(/--flat-speed/);
    const r = backtestRide(pts, { massKg: 85, flatSpeedKmh: 25, stops: { stopMinPer100Km: 60, sleepAfterRidingHours: 0, sleepDurationMin: 0 } });
    expect(r.powerSource).toBe("speed");
    expect(r.powerUsedW).toBeGreaterThan(80);
    expect(r.predictedElapsedS).toBeGreaterThan(r.predictedMovingTimeS);
    const km = r.analysis.distanceM / 1000;
    expect((r.predictedElapsedS ?? 0) - r.predictedMovingTimeS).toBeCloseTo((60 * km * 60) / 100, -1);
    expect(r.elapsedErrorPct).toBeTypeOf("number");
  });
});
