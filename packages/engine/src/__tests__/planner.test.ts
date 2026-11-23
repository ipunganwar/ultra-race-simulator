import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNER_SETTINGS, PlannerSettingsSchema, basePowerFromSettings, toSimulationInputs } from "../planner";
import { solveSpeedMs } from "../physics";

describe("planner settings", () => {
  it("defaults parse and map to engine inputs", () => {
    const { rider, strategy } = toSimulationInputs(DEFAULT_PLANNER_SETTINGS);
    expect(rider.massKg).toBe(84);
    expect(rider.basePowerW).toBeCloseTo(220 * 0.65, 6);
    expect(strategy.sleepAfterRidingHours).toBe(18);
  });

  it("speed fallback inverts the physics model", () => {
    const s = PlannerSettingsSchema.parse({ pacingMode: "speed", flatSpeedKmh: 27 });
    const p = basePowerFromSettings(s);
    const v = solveSpeedMs({ powerW: p, gradePct: 0, massKg: 84, cdA: s.cdA, crr: s.crr, rho: 1.225, drivetrainEff: 0.975 });
    expect(v * 3.6).toBeCloseTo(27, 3);
  });

  it("rejects bad values and bad start time format", () => {
    expect(PlannerSettingsSchema.safeParse({ riderMassKg: 5 }).success).toBe(false);
    expect(PlannerSettingsSchema.safeParse({ startLocal: "besok pagi" }).success).toBe(false);
    expect(PlannerSettingsSchema.safeParse({ startLocal: "2026-12-01T05:00" }).success).toBe(true);
  });
});
