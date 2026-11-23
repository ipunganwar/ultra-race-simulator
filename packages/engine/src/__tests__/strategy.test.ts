import { describe, expect, it } from "vitest";
import { parseGpx } from "../gpx";
import { buildRoute } from "../route";
import { simulate } from "../simulate";
import type { StrategyInput } from "../schemas";
import { syntheticGpx } from "./helpers";

// 100 km flat along lon 0 from the equator.
const route = buildRoute(parseGpx(syntheticGpx(100_000, 500, () => 0)).points, { stepM: 100 });
const rider = { massKg: 85, basePowerW: 160, fatigueDecayPctPerHour: 0 };
const noSleep: StrategyInput = { sleepMode: "none", nightEnabled: false, stopMinPer100Km: 20 };
const MIN = 60;

describe("short stops: checkpoint stops count toward the allowance", () => {
  const stop = (cpStops: number[]): number =>
    simulate(route, rider, {
      ...noSleep,
      checkpoints: cpStops.map((m, i) => ({ id: `c${i}`, name: `CP${i}`, distM: 25_000 * (i + 1), stopMin: m })),
    }).scenarios.base.stopTimeS;

  it("total = max(allowance, Σ checkpoint stops)", () => {
    expect(stop([])).toBeCloseTo(20 * MIN, 2);
    expect(stop([15])).toBeCloseTo(20 * MIN, 2);
    expect(stop([10, 5])).toBeCloseTo(20 * MIN, 2);
    expect(stop([30])).toBeCloseTo(30 * MIN, 2);
    expect(stop([20, 20])).toBeCloseTo(40 * MIN, 2);
  });

  it("checkpoints at km 0 or the finish add no time; totals stay consistent", () => {
    const r = simulate(route, rider, {
      ...noSleep,
      checkpoints: [
        { id: "s", name: "Start", distM: 0, stopMin: 30 },
        { id: "f", name: "Finish", distM: 100_000, stopMin: 30 }, // GPX distance is within ~1 m of 100 km
      ],
    });
    const b = r.scenarios.base;
    expect(b.stopTimeS).toBeCloseTo(20 * MIN, 2);
    expect(b.checkpointStopS).toBe(0);
    expect(b.stopTimeS - b.checkpointStopS).toBeCloseTo(20 * MIN, 2);
    expect(b.totalTimeS).toBeCloseTo(b.movingTimeS + b.stopTimeS + b.sleepTimeS, 6);
    expect(r.checkpoints[0]?.arrivalS.base).toBe(0);
    expect(r.checkpoints[1]?.arrivalS.base).toBeCloseTo(b.totalTimeS, 1);
  });

  it("checkpointStopS is the inside-route Σ, and stopTimeS − checkpointStopS is the spread remainder (≥ 0)", () => {
    const cases: { stopMinPer100Km: number; cps: { distM: number; stopMin: number }[] }[] = [
      { stopMinPer100Km: 20, cps: [] },
      { stopMinPer100Km: 20, cps: [{ distM: 25_000, stopMin: 15 }] }, // Σ < allowance → spread > 0
      { stopMinPer100Km: 20, cps: [{ distM: 25_000, stopMin: 30 }] }, // Σ > allowance → spread 0
      { stopMinPer100Km: 20, cps: [{ distM: 25_000, stopMin: 20 }, { distM: 50_000, stopMin: 20 }] },
      {
        stopMinPer100Km: 20,
        cps: [
          { distM: 0, stopMin: 30 },
          { distM: 50_000, stopMin: 10 },
          { distM: 100_000, stopMin: 30 },
        ],
      },
    ];
    const factors = { optimistic: 0.75, base: 1, conservative: 1.25 } as const;
    for (const { stopMinPer100Km, cps } of cases) {
      const r = simulate(route, rider, {
        ...noSleep,
        stopMinPer100Km,
        checkpoints: cps.map((c, i) => ({ id: `c${i}`, name: `CP${i}`, distM: c.distM, stopMin: c.stopMin })),
      });
      for (const name of ["optimistic", "base", "conservative"] as const) {
        const s = r.scenarios[name];
        const stopFactor = factors[name];
        const inside = (d: number): boolean => d > 1 && d < route.distanceM - 1;
        const expectedCp = cps.filter((c) => inside(c.distM)).reduce((a, c) => a + c.stopMin * 60 * stopFactor, 0);
        const allowance = (route.distanceM / 100_000) * stopMinPer100Km * 60 * stopFactor;
        const spread = Math.max(0, allowance - expectedCp);
        expect(s.checkpointStopS).toBeCloseTo(expectedCp, 6);
        expect(s.stopTimeS - s.checkpointStopS).toBeGreaterThanOrEqual(-1e-9);
        expect(s.stopTimeS - s.checkpointStopS).toBeCloseTo(spread, 2);
        expect(s.stopTimeS).toBeCloseTo(Math.max(allowance, expectedCp), 2);
      }
    }
  });
});

describe("checkpoint arrivals and cutoffs", () => {
  const cp = { id: "cp", name: "CP Tengah", distM: 50_000, stopMin: 30 };
  const r0 = simulate(route, rider, { ...noSleep, checkpoints: [cp] });
  const c0 = r0.checkpoints[0];

  it("arrival per scenario is ordered and departure = arrival + stop", () => {
    expect(c0).toBeDefined();
    if (!c0) return;
    expect(c0.arrivalS.optimistic).toBeLessThan(c0.arrivalS.base);
    expect(c0.arrivalS.base).toBeLessThan(c0.arrivalS.conservative);
    expect(c0.departureS.base - c0.arrivalS.base).toBeCloseTo(30 * MIN, 6);
    expect(c0.departureS.conservative - c0.arrivalS.conservative).toBeCloseTo(30 * MIN * 1.25, 6);
    // Roughly half of the moving time + half of the spread stops (none here: CP stop ≥ allowance).
    expect(c0.arrivalS.base).toBeCloseTo(r0.scenarios.base.movingTimeS / 2, -2);
    expect(c0.status.base).toBe("none");
  });

  it("flags miss / tight / ok per scenario", () => {
    if (!c0) return;
    const cutoff = c0.arrivalS.base - 60; // base is 1 min late
    const r = simulate(route, rider, { ...noSleep, cutoffMarginMin: 60, checkpoints: [{ ...cp, cutoffElapsedS: cutoff }] });
    const c = r.checkpoints[0];
    expect(c?.status.base).toBe("miss");
    expect(c?.slackS?.base).toBeCloseTo(-60, 6);
    expect(c?.status.conservative).toBe("miss");
    expect(c0.arrivalS.optimistic).toBeLessThan(cutoff); // 5% more power arrives a few minutes earlier
    expect(c?.status.optimistic).toBe("tight");

    const generous = simulate(route, rider, {
      ...noSleep,
      checkpoints: [{ ...cp, cutoffElapsedS: c0.arrivalS.conservative + 3 * 3600 }],
    }).checkpoints[0];
    expect(generous?.status).toEqual({ optimistic: "ok", base: "ok", conservative: "ok" });

    const tight = simulate(route, rider, {
      ...noSleep,
      checkpoints: [{ ...cp, cutoffElapsedS: c0.arrivalS.base + 20 * MIN }],
    }).checkpoints[0];
    expect(tight?.status.base).toBe("tight");
  });

  it("checkpoints past the finish are clamped with a warning", () => {
    const r = simulate(route, rider, { ...noSleep, checkpoints: [{ id: "x", name: "Lewat", distM: 150_000 }] });
    expect(r.checkpoints[0]?.distM).toBe(route.distanceM);
    expect(r.warnings.some((w) => w.includes("Lewat"))).toBe(true);
  });

  it("rejects duplicate checkpoint ids", () => {
    expect(() => simulate(route, rider, { checkpoints: [cp, cp] })).toThrow(/duplikat/);
  });
});

describe("sleep modes", () => {
  const tired = { ...rider, fatigueDecayPctPerHour: 3 };
  const base = { ...noSleep, stopMinPer100Km: 0, sleepAfterRidingHours: 1, sleepDurationMin: 30 };

  it("planned: sleeps only at the chosen km, ignoring the interval rule", () => {
    const r = simulate(route, tired, { ...base, sleepMode: "planned", plannedSleeps: [{ distM: 50_000, durationMin: 120 }] });
    expect(r.scenarios.base.sleepCount).toBe(1);
    expect(r.scenarios.base.sleepTimeS).toBeCloseTo(120 * MIN, 6);
  });

  it("planned sleep resets fatigue (power jumps back up after the sleep km)", () => {
    const r = simulate(route, tired, { ...base, sleepMode: "planned", plannedSleeps: [{ distM: 50_000, durationMin: 120 }] });
    const before = r.segments.find((s) => s.startM >= 49_800);
    const after = r.segments.find((s) => s.startM >= 50_100);
    expect(after?.powerW ?? 0).toBeGreaterThan(before?.powerW ?? Infinity);
  });

  it("checkpoint sleep counts only in planned/both modes", () => {
    const cps = [{ id: "a", name: "A", distM: 40_000, sleepMin: 60 }];
    expect(simulate(route, tired, { ...base, sleepMode: "none", checkpoints: cps }).scenarios.base.sleepCount).toBe(0);
    const p = simulate(route, tired, { ...base, sleepMode: "planned", checkpoints: cps });
    expect(p.scenarios.base.sleepCount).toBe(1);
    expect(p.checkpoints[0]?.departureS.base).toBeCloseTo((p.checkpoints[0]?.arrivalS.base ?? 0) + 60 * MIN, 6);
  });

  it("interval and both: interval adds sleeps; both also honours planned ones", () => {
    const interval = simulate(route, tired, { ...base, sleepMode: "interval" }).scenarios.base.sleepCount;
    const both = simulate(route, tired, { ...base, sleepMode: "both", plannedSleeps: [{ distM: 10_000, durationMin: 30 }] });
    expect(interval).toBeGreaterThan(1);
    expect(both.scenarios.base.sleepCount).toBeGreaterThanOrEqual(interval);
    expect(simulate(route, tired, { ...base, sleepMode: "none" }).scenarios.base.sleepCount).toBe(0);
  });

  it("warns when planned mode has no sleep locations", () => {
    expect(simulate(route, rider, { ...base, sleepMode: "planned" }).warnings.join(" ")).toMatch(/lokasi tidur/);
  });
});

describe("night riding", () => {
  // Equator, lon 0, equinox: sunset ≈ 18:0x UTC. Start 16:00 UTC → the ride runs into the dark.
  const start = Date.parse("2026-03-20T16:00:00Z");
  const night: StrategyInput = { ...noSleep, nightEnabled: true, stopMinPer100Km: 0, startEpochMs: start, nightPowerFactor: 0.9, nightMaxSpeedKmh: 45 };

  it("marks segments after sunset as night and applies the power factor", () => {
    const r = simulate(route, rider, night);
    const day = r.segments.filter((s) => !s.night);
    const dark = r.segments.filter((s) => s.night);
    expect(r.segments[0]?.night).toBe(false);
    expect(dark.length).toBeGreaterThan(0);
    expect(day[0]?.powerW).toBeCloseTo(160, 6);
    expect(dark[0]?.powerW).toBeCloseTo(144, 6);
    expect(r.scenarios.base.nightMovingS).toBeGreaterThan(0);
    expect(r.marks.some((m) => m.night)).toBe(true);
    const ss = r.sunAtStart?.sunsetMs ?? 0;
    const firstDark = dark[0];
    // First dark segment starts within one segment of sunset.
    expect(Math.abs(start + ((firstDark?.cumulativeElapsedS ?? 0) - (firstDark?.timeS ?? 0)) * 1000 - ss) / 60_000).toBeLessThan(2);
  });

  it("night makes the ride slower; disabled or no start → no night", () => {
    const withNight = simulate(route, rider, night).scenarios.base.totalTimeS;
    const off = simulate(route, rider, { ...night, nightEnabled: false });
    expect(withNight).toBeGreaterThan(off.scenarios.base.totalTimeS);
    expect(off.segments.some((s) => s.night)).toBe(false);
    const { startEpochMs: _s, ...noStart } = night;
    const ns = simulate(route, rider, noStart);
    expect(ns.segments.some((s) => s.night)).toBe(false);
    expect(ns.warnings.join(" ")).toMatch(/start belum diisi/);
  });
});
