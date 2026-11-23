import { describe, expect, it } from "vitest";
import { parseGpx } from "../gpx";
import { buildRoute } from "../route";
import { simulate, type SimulationResult } from "../simulate";
import type { StrategyInput } from "../schemas";
import { epochToZonedLocal } from "../zoned";
import { syntheticGpx } from "./helpers";

// 700 km flat; constant speed (no fatigue, no stops) so sleep timing is easy to reason about.
const route = buildRoute(parseGpx(syntheticGpx(700_000, 1000, () => 0)).points, { stepM: 500 });
const rider = { massKg: 84, basePowerW: 100, fatigueDecayPctPerHour: 0, maxSpeedKmh: 60 };
const START = Date.UTC(2026, 4, 21, 23, 0); // 06:00 WIB on 22 May
// Explicit test parameters (independent of the calibrated defaults).
const T = { windowStartMin: 1350, windowH: 4, minRidingH: 9, maxAwakeH: 30, wakeMin: 360, minDurationMin: 120, maxDurationMin: 600, skipIfFinishWithinH: 2 };
const base: StrategyInput = { sleepMode: "clock", clockSleep: T, nightEnabled: false, stopMinPer100Km: 0, startEpochMs: START, timeZone: "Asia/Jakarta" };

/** Sleeps in the base scenario: local start time (HH:mm) and duration (min), from jumps in elapsed time. */
function sleeps(r: SimulationResult, tz = "Asia/Jakarta", startMs = START): { at: string; min: number; ridingH: number }[] {
  const out: { at: string; min: number; ridingH: number }[] = [];
  let prev = 0;
  for (const s of r.segments) {
    const gap = s.cumulativeElapsedS - s.timeS - prev; // time not explained by riding this segment
    if (gap > 30 * 60) {
      const at = startMs + (prev + 0) * 1000;
      out.push({ at: epochToZonedLocal(at, tz).slice(11), min: Math.round(gap / 60), ridingH: (s.cumulativeMovingS - s.timeS) / 3600 });
    }
    prev = s.cumulativeElapsedS;
  }
  return out;
}

describe("clock sleep mode", () => {
  it("sleeps when the local window opens (after min riding) and wakes at the wake time", () => {
    const r = simulate(route, rider, { ...base, clockSleep: { ...T, windowStartMin: 22 * 60 + 30, minRidingH: 9, wakeMin: 6 * 60 } });
    const s = sleeps(r);
    expect(s.length).toBeGreaterThanOrEqual(1);
    // First sleep: the first segment end at/after 22:30 local; wake ≈ 06:00 → ~7.5 h.
    const at = s[0]?.at ?? "";
    expect(at >= "22:30" && at < "22:45").toBe(true);
    expect(s[0]?.min).toBeGreaterThan(7 * 60);
    expect(s[0]?.min).toBeLessThanOrEqual(7.5 * 60);
    expect(r.scenarios.base.sleepCount).toBe(s.length);
  });

  it("respects the minimum riding time: a late start skips the first night", () => {
    const lateStart = Date.UTC(2026, 4, 22, 10, 0); // 17:00 WIB → only ~5.5 h riding by 22:30
    const r = simulate(route, rider, { ...base, startEpochMs: lateStart, clockSleep: { ...T, minRidingH: 9, windowH: 2 } });
    const s = sleeps(r, "Asia/Jakarta", lateStart);
    expect(s.every((x) => x.ridingH >= 9)).toBe(true);
    const first = s[0];
    if (first) expect(first.at < "22:30").toBe(false);
    // With a lower minimum it does sleep in the first window, after ~5.5 h riding.
    const eager = sleeps(simulate(route, rider, { ...base, startEpochMs: lateStart, clockSleep: { ...T, minRidingH: 4, windowH: 2 } }), "Asia/Jakarta", lateStart);
    expect(eager[0]?.ridingH).toBeCloseTo(5.5, 0);
  });

  it("duration is clamped to min/max, or fixed when wakeMin is null", () => {
    const short = simulate(route, rider, { ...base, clockSleep: { ...T, wakeMin: 23 * 60, minDurationMin: 180 } });
    expect(sleeps(short)[0]?.min).toBeCloseTo(180, -1);
    const long = simulate(route, rider, { ...base, clockSleep: { ...T, wakeMin: 12 * 60, maxDurationMin: 300 } });
    expect(sleeps(long)[0]?.min).toBeCloseTo(300, -1);
    const fixed = simulate(route, rider, { ...base, sleepDurationMin: 95, clockSleep: { ...T, wakeMin: null, minDurationMin: 0 } });
    expect(sleeps(fixed)[0]?.min).toBeCloseTo(95, -1);
  });

  it("safety rule: sleeps after max awake time even outside the window", () => {
    // Window can never be reached with this min riding; safety must kick in.
    const r = simulate(route, rider, { ...base, clockSleep: { ...T, minRidingH: 48, maxAwakeH: 6, wakeMin: null }, sleepDurationMin: 60 });
    const s = sleeps(r);
    expect(s.length).toBeGreaterThan(2);
    expect(s[0]?.ridingH).toBeCloseTo(6, 0);
  });

  it("pushes on when the finish is close", () => {
    // 400 km at ~26 km/h ≈ 15.5 h from 10:00 WIB → at 22:30 about 3 h of riding remain.
    const r400 = buildRoute(parseGpx(syntheticGpx(400_000, 1000, () => 0)).points, { stepM: 500 });
    const start = Date.UTC(2026, 4, 22, 3, 0); // 10:00 WIB
    const pushOn = simulate(r400, rider, { ...base, startEpochMs: start, clockSleep: { ...T, minRidingH: 9, skipIfFinishWithinH: 4 } });
    const sleepAnyway = simulate(r400, rider, { ...base, startEpochMs: start, clockSleep: { ...T, minRidingH: 9, skipIfFinishWithinH: 0 } });
    expect(sleepAnyway.scenarios.base.sleepCount).toBe(1);
    expect(pushOn.scenarios.base.sleepCount).toBe(0);
  });

  it("uses the event time zone, not UTC/host", () => {
    const jkt = sleeps(simulate(route, rider, base))[0];
    // Same instant start, but the rules evaluated in London time (UTC+1 in May): window opens 6 h "later" in WIB terms.
    const ldn = sleeps(simulate(route, rider, { ...base, timeZone: "Europe/London" }), "Europe/London")[0];
    expect(jkt?.at.startsWith("22:3")).toBe(true);
    expect(ldn?.at.startsWith("22:3")).toBe(true);
    expect(ldn?.ridingH).not.toBeCloseTo(jkt?.ridingH ?? 0, 0);
  });

  it("without a start time: warning, falls back to the interval rule", () => {
    const { startEpochMs: _omit, ...noStart } = base;
    const r = simulate(route, rider, { ...noStart, sleepAfterRidingHours: 10, sleepDurationMin: 300 });
    // ~27 h riding → sleeps after 10 h and 20 h riding, 300 min each.
    expect(r.scenarios.base.sleepCount).toBe(2);
    expect(r.scenarios.base.sleepTimeS).toBe(2 * 300 * 60);
    expect(r.warnings.join()).toMatch(/butuh waktu start; sementara dipakai aturan interval/);
  });

  it("scenario spread scales the sleep duration", () => {
    const r = simulate(route, rider, { ...base, clockSleep: { ...T, wakeMin: null, minDurationMin: 0 }, sleepDurationMin: 100, scenarioStopPct: 25 });
    const n = r.scenarios.base.sleepCount;
    expect(r.scenarios.conservative.sleepTimeS / Math.max(1, r.scenarios.conservative.sleepCount)).toBeCloseTo(125 * 60, -1);
    expect(r.scenarios.base.sleepTimeS).toBeCloseTo(n * 100 * 60, -1);
  });
});
