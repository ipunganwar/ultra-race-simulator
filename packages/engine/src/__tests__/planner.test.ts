import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLANNER_SETTINGS,
  PlannerSettingsSchema,
  basePowerFromSettings,
  toSimulationInputs,
  upgradeOldMassDefaults,
  type ParseLocal,
} from "../planner";
import { solveSpeedMs } from "../physics";

// Flat 24 km/h at 93 kg (physics inversion); asserted by value so a change in the model shows up here.
const BASE_W = 87.6;

describe("planner settings", () => {
  it("defaults: speed mode with calibrated values, mapped to engine inputs", () => {
    expect(DEFAULT_PLANNER_SETTINGS.pacingMode).toBe("speed");
    const { rider, strategy } = toSimulationInputs(DEFAULT_PLANNER_SETTINGS);
    expect(rider.massKg).toBe(93);
    // 24 km/h on flat at 93 kg, CdA 0.32, Crr 0.0045 ≈ 87.6 W at the crank.
    expect(rider.basePowerW).toBeCloseTo(BASE_W, 1);
    expect(rider.climbPowerFactor).toBeCloseTo(1.6, 9);
    expect(rider.descentPowerFactor).toBeCloseTo(0.1, 9);
    expect(rider.climbThresholdPct).toBe(1);
    expect(rider.maxSpeedKmh).toBe(30);
    expect(strategy.sleepAfterRidingHours).toBe(11);
    expect(strategy.stopMinPer100Km).toBe(130);
  });

  it("power mode stays available", () => {
    const { rider } = toSimulationInputs(PlannerSettingsSchema.parse({ pacingMode: "power", ftpW: 220, targetPctFtp: 65 }));
    expect(rider.basePowerW).toBeCloseTo(143, 6);
  });

  it("speed fallback inverts the physics model", () => {
    const s = PlannerSettingsSchema.parse({ pacingMode: "speed", flatSpeedKmh: 27 });
    const p = basePowerFromSettings(s);
    const v = solveSpeedMs({ powerW: p, gradePct: 0, massKg: 93, cdA: s.cdA, crr: s.crr, rho: 1.225, drivetrainEff: 0.975 });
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
    expect(s.sleepMode).toBe(DEFAULT_PLANNER_SETTINGS.sleepMode);
    expect(s.nightEnabled).toBe(true);
  });
});

import { ROUTE_PLAN_KEYS, defaultRoutePlan, mergeSettings, migrateLegacySettings, splitSettings } from "../planner";

describe("event time zone", () => {
  const base = PlannerSettingsSchema.parse({
    startLocal: "2026-10-31T20:00",
    checkpoints: [{ id: "a", name: "A", km: 10, cutoffKind: "clock", cutoffLocal: "2026-11-01T08:00" }],
  });
  it("clock cutoffs use the event zone, not the host zone (DST fall-back adds an hour)", () => {
    const ny = toSimulationInputs({ ...base, timeZone: "America/New_York" });
    expect(ny.strategy.checkpoints?.[0]?.cutoffElapsedS).toBe(13 * 3600);
    expect(ny.strategy.startEpochMs).toBe(Date.UTC(2026, 10, 1, 0, 0));
    const jkt = toSimulationInputs({ ...base, timeZone: "Asia/Jakarta" });
    expect(jkt.strategy.checkpoints?.[0]?.cutoffElapsedS).toBe(12 * 3600);
    expect(jkt.strategy.startEpochMs).toBe(Date.UTC(2026, 9, 31, 13, 0));
  });
  it("warns when a time falls in a DST gap", () => {
    const r = toSimulationInputs({ ...base, timeZone: "America/New_York", startLocal: "2026-03-08T02:30", checkpoints: [] });
    expect(r.warnings.join()).toMatch(/tidak ada di America\/New_York/);
  });
  it("rejects unknown zones; empty = host zone", () => {
    expect(PlannerSettingsSchema.safeParse({ timeZone: "Asia/Atlantis" }).success).toBe(false);
    expect(PlannerSettingsSchema.parse({}).timeZone).toBe("");
  });
});

describe("per-route plans", () => {
  const full = PlannerSettingsSchema.parse({
    ftpW: 250,
    startLocal: "2026-12-01T06:00",
    timeZone: "Asia/Makassar",
    sleepMode: "planned",
    plannedSleeps: [{ km: 300, durationMin: 60 }],
    checkpoints: [{ id: "a", name: "A", km: 10 }],
  });
  it("split → merge round-trips, and keys land in the right half", () => {
    const { global, plan } = splitSettings(full);
    expect(Object.keys(plan).sort()).toEqual([...ROUTE_PLAN_KEYS].sort());
    expect(global).toHaveProperty("ftpW", 250);
    expect(global).not.toHaveProperty("checkpoints");
    expect(mergeSettings(global, plan)).toEqual(full);
  });
  it("migrates the v1 single blob; empty plans become null; garbage → defaults", () => {
    const m = migrateLegacySettings(JSON.parse(JSON.stringify({ ...full, timeZone: undefined })));
    expect(m.global.ftpW).toBe(250);
    expect(m.plan?.checkpoints).toHaveLength(1);
    expect(m.plan?.timeZone).toBe("");
    expect(migrateLegacySettings({ ftpW: 260 }).plan).toBeNull();
    expect(migrateLegacySettings("nope")).toEqual({ global: splitSettings(DEFAULT_PLANNER_SETTINGS).global, plan: null });
  });
  it("new route plan defaults the zone to the given/host zone", () => {
    expect(defaultRoutePlan("Asia/Jayapura").timeZone).toBe("Asia/Jayapura");
    expect(defaultRoutePlan().timeZone).not.toBe("");
  });
});

describe("clock sleep settings", () => {
  it("defaults to clock; clock params map to engine minutes and the event zone", () => {
    expect(DEFAULT_PLANNER_SETTINGS.sleepMode).toBe("clock");
    expect(toSimulationInputs(DEFAULT_PLANNER_SETTINGS).strategy.clockSleep).toMatchObject({ windowStartMin: 1380, wakeMin: 300, skipIfFinishWithinH: 0 });
    const s = PlannerSettingsSchema.parse({ sleepMode: "clock", timeZone: "Asia/Jakarta", clockSleepStart: "22:30", clockWake: "05:45" });
    const { strategy } = toSimulationInputs(s);
    expect(strategy.sleepMode).toBe("clock");
    expect(strategy.timeZone).toBe("Asia/Jakarta");
    expect(strategy.clockSleep).toEqual({
      windowStartMin: 1350,
      windowH: 4,
      minRidingH: 6,
      maxAwakeH: 30,
      wakeMin: 345,
      minDurationMin: 180,
      maxDurationMin: 600,
      skipIfFinishWithinH: 0,
    });
  });

  it("empty wake = fixed duration; min > max is swapped with a warning; bad times are rejected", () => {
    const s = PlannerSettingsSchema.parse({ sleepMode: "clock", clockWake: "", sleepMinDurationMin: 500, sleepMaxDurationMin: 200 });
    const { strategy, warnings } = toSimulationInputs(s);
    expect(strategy.clockSleep?.wakeMin).toBeNull();
    expect(strategy.clockSleep?.minDurationMin).toBe(200);
    expect(strategy.clockSleep?.maxDurationMin).toBe(500);
    expect(warnings.some((w) => w.includes("ditukar"))).toBe(true);
    expect(PlannerSettingsSchema.safeParse({ clockSleepStart: "24:00" }).success).toBe(false);
    expect(PlannerSettingsSchema.safeParse({ clockSleepStart: "" }).success).toBe(false);
    expect(PlannerSettingsSchema.safeParse({ clockWake: "6:30" }).success).toBe(false);
  });
});

describe("mass", () => {
  it("defaults: rider 82 + bike 11 + luggage 0 (placeholder); luggage adds to the total", () => {
    expect(toSimulationInputs(DEFAULT_PLANNER_SETTINGS).rider.massKg).toBe(93);
    expect(toSimulationInputs(PlannerSettingsSchema.parse({ luggageKg: 4.5 })).rider.massKg).toBe(97.5);
    expect(PlannerSettingsSchema.safeParse({ luggageKg: -1 }).success).toBe(false);
  });

  it("old untouched mass defaults (70 + 14) are upgraded; edited values are kept", () => {
    expect(upgradeOldMassDefaults({ riderMassKg: 70, bikeGearMassKg: 14 })).toEqual({ riderMassKg: 82, bikeGearMassKg: 11 });
    expect(upgradeOldMassDefaults({ riderMassKg: 75, bikeGearMassKg: 14 })).toEqual({ riderMassKg: 75, bikeGearMassKg: 14 });
  });
});

describe("stop budget range", () => {
  it("accepts measured hilly-ride stop rates above 240 min/100 km (ride D: 253), up to 600", () => {
    expect(PlannerSettingsSchema.safeParse({ stopMinPer100Km: 253 }).success).toBe(true);
    expect(PlannerSettingsSchema.safeParse({ stopMinPer100Km: 601 }).success).toBe(false);
    expect(toSimulationInputs(PlannerSettingsSchema.parse({ stopMinPer100Km: 253 })).strategy.stopMinPer100Km).toBe(253);
  });
});
