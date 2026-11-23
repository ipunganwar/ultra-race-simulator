import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { parseGpx } from "../gpx";
import { buildRoute } from "../route";
import { simulate } from "../simulate";
import small from "./fixtures/small.gpx?raw";
import { hillyProfile, syntheticGpx } from "./helpers";

const rider = { massKg: 85, basePowerW: 160 };

describe("simulate (end-to-end: GPX → route → plan)", () => {
  const route = buildRoute(parseGpx(syntheticGpx(30_000, 50, hillyProfile)).points);
  const res = simulate(route, rider, { sleepAfterRidingHours: 0 });

  it("returns ordered scenarios and consistent totals", () => {
    const { optimistic, base, conservative } = res.scenarios;
    expect(optimistic.totalTimeS).toBeLessThan(base.totalTimeS);
    expect(base.totalTimeS).toBeLessThan(conservative.totalTimeS);
    expect(base.totalTimeS).toBeCloseTo(base.movingTimeS + base.stopTimeS + base.sleepTimeS, 6);
    expect(res.segments.at(-1)?.cumulativeMovingS).toBeCloseTo(base.movingTimeS, 6);
  });

  it("climbs are slower than flat, descents respect the speed cap", () => {
    const flat = res.segments.filter((s) => s.endM < 9_000);
    const climb = res.segments.filter((s) => s.startM > 11_000 && s.endM < 19_000);
    const descent = res.segments.filter((s) => s.startM > 21_000 && s.endM < 29_000);
    const avg = (xs: { speedKmh: number }[]): number => xs.reduce((a, s) => a + s.speedKmh, 0) / xs.length;
    expect(avg(climb)).toBeLessThan(avg(flat));
    expect(Math.max(...descent.map((s) => s.speedKmh))).toBeLessThanOrEqual(60 + 1e-9);
  });

  it("is deterministic", () => {
    expect(simulate(route, rider, { sleepAfterRidingHours: 0 })).toEqual(res);
  });

  it("adds sleep blocks on long rides and fatigue slows later segments", () => {
    const flat = buildRoute(parseGpx(syntheticGpx(400_000, 1000, () => 0)).points, { stepM: 500 });
    const r = simulate(flat, rider, { sleepAfterRidingHours: 5, sleepDurationMin: 60 });
    expect(r.scenarios.base.sleepCount).toBeGreaterThan(0);
    expect(r.scenarios.base.sleepTimeS).toBe(r.scenarios.base.sleepCount * 3600);
    const first = r.segments[0];
    const later = r.segments[200];
    expect(later?.powerW).toBeLessThan(first?.powerW ?? 0);
  });

  it("works on the small fixture", () => {
    const r = simulate(buildRoute(parseGpx(small).points), rider);
    expect(r.distanceM).toBeGreaterThan(400);
    expect(r.scenarios.base.movingTimeS).toBeGreaterThan(0);
  });

  it("rejects invalid rider input via zod", () => {
    expect(() => simulate(route, { massKg: -1, basePowerW: 160 })).toThrow(ZodError);
  });
});

describe("timeline marks", () => {
  it("emits a mark every 10 km plus finish, increasing, with finish = total time", () => {
    const route = buildRoute(parseGpx(syntheticGpx(35_000, 50, hillyProfile)).points);
    const r = simulate(route, rider, { sleepAfterRidingHours: 0 });
    expect(r.marks.map((m) => Math.round(m.distM / 1000))).toEqual([10, 20, 30, 35]);
    const base = r.marks.map((m) => m.elapsedS.base);
    expect([...base].sort((a, b) => a - b)).toEqual(base);
    expect(r.marks.at(-1)?.elapsedS.base).toBeCloseTo(r.scenarios.base.totalTimeS, 6);
    expect(r.marks.at(-1)?.elapsedS.conservative).toBeCloseTo(r.scenarios.conservative.totalTimeS, 6);
    expect(r.segments.at(-1)?.cumulativeElapsedS).toBeCloseTo(r.scenarios.base.totalTimeS, 6);
  });
});
