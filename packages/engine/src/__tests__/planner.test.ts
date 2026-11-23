import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNER_SETTINGS, PlannerSettingsSchema, basePowerFromSettings, toSimulationInputs, type ParseLocal } from "../planner";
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

describe("planner → strategy (checkpoints, cutoffs, sleep, night)", () => {
  const utc: ParseLocal = (l) => Date.parse(l + ":00Z");
  const cp = { id: "a", name: "CP A", km: 120 };

  it("converts clock cutoffs relative to the start, elapsed cutoffs to seconds", () => {
    const s = PlannerSettingsSchema.parse({
      startLocal: "2026-12-01T05:00",
      checkpoints: [
        { ...cp, cutoffKind: "clock", cutoffLocal: "2026-12-01T17:30", stopMin: 15 },
        { id: "b", name: "CP B", km: 300, cutoffKind: "elapsed", cutoffElapsedH: 20 },
      ],
      nightPowerPct: 85,
    });
    const { strategy, warnings } = toSimulationInputs(s, utc);
    expect(warnings).toEqual([]);
    expect(strategy.startEpochMs).toBe(Date.parse("2026-12-01T05:00:00Z"));
    expect(strategy.checkpoints?.[0]).toMatchObject({ distM: 120_000, stopMin: 15, cutoffElapsedS: 12.5 * 3600 });
    expect(strategy.checkpoints?.[1]?.cutoffElapsedS).toBe(20 * 3600);
    expect(strategy.nightPowerFactor).toBeCloseTo(0.85, 9);
  });

  it("clock cutoff without a start time is ignored with a warning", () => {
    const s = PlannerSettingsSchema.parse({ checkpoints: [{ ...cp, cutoffKind: "clock", cutoffLocal: "2026-12-01T17:30" }] });
    const { strategy, warnings } = toSimulationInputs(s, utc);
    expect(strategy.checkpoints?.[0]?.cutoffElapsedS).toBeUndefined();
    expect(strategy.startEpochMs).toBeUndefined();
    expect(warnings[0]).toMatch(/start belum diisi/);
  });

  it("requires a cutoff value for the chosen cutoff kind", () => {
    expect(PlannerSettingsSchema.safeParse({ checkpoints: [{ ...cp, cutoffKind: "elapsed" }] }).success).toBe(false);
    expect(PlannerSettingsSchema.safeParse({ checkpoints: [{ ...cp, name: " " }] }).success).toBe(false);
  });

  it("older saved settings (without the new fields) still parse", () => {
    const old = { schemaVersion: 1, riderMassKg: 72, ftpW: 250, startLocal: "" };
    const s = PlannerSettingsSchema.parse(old);
    expect(s.checkpoints).toEqual([]);
    expect(s.sleepMode).toBe("interval");
    expect(s.nightEnabled).toBe(true);
  });
});
