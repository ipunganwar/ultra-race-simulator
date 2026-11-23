import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { DEFAULT_PLANNER_SETTINGS, PlannerSettingsSchema, toSimulationInputs } from "../planner";
import { FREQUENT_STOP_MIN_PER_100KM, PRESET_LEVELS, REST_STYLES, SLEEP_HOUR_OPTIONS, beginnerPreset, type BeginnerInput } from "../presets";
import { parseGpx } from "../gpx";
import { buildRoute } from "../route";
import { simulate } from "../simulate";
import { syntheticGpx } from "./helpers";

// 600 km, gently rolling; start 06:00 WIB.
const route = buildRoute(parseGpx(syntheticGpx(600_000, 1000, (km) => 50 * Math.sin(km / 7))).points, { stepM: 500 });
const run = (input: BeginnerInput) => {
  const { settings } = beginnerPreset(input);
  const { rider, strategy } = toSimulationInputs({ ...settings, startLocal: "2026-12-01T06:00", timeZone: "Asia/Jakarta" });
  return simulate(route, rider, strategy).scenarios.base;
};

describe("beginner presets", () => {
  it("sedang + tidur-malam = the calibrated defaults, marked as calibrated", () => {
    const r = beginnerPreset({ level: "sedang", restStyle: "tidur-malam" });
    expect(r.settings).toEqual(DEFAULT_PLANNER_SETTINGS);
    expect(r.meta.confidence).toBe("dikalibrasi");
    expect(r.meta.elapsedRatioTarget).toBe(1);
  });

  it("every combination is schema-valid; all but the calibrated one are 'perkiraan kasar'", () => {
    for (const level of PRESET_LEVELS)
      for (const restStyle of REST_STYLES) {
        const r = beginnerPreset({ level, restStyle });
        expect(PlannerSettingsSchema.safeParse(r.settings).success).toBe(true);
        if (level !== "sedang" || restStyle !== "tidur-malam") expect(r.meta.confidence).toBe("perkiraan kasar");
        if (level !== "sedang") expect(r.meta.sources.join()).toMatch(/PBP 2023.*N=3033/);
      }
  });

  it("level orders speed, stops and finish time: kencang < sedang < santai", () => {
    const s = (level: BeginnerInput["level"]) => beginnerPreset({ level, restStyle: "tidur-malam" }).settings;
    expect(s("santai").flatSpeedKmh).toBeLessThan(s("sedang").flatSpeedKmh);
    expect(s("kencang").flatSpeedKmh).toBeGreaterThan(s("sedang").flatSpeedKmh);
    expect(s("kencang").stopMinPer100Km).toBeLessThan(s("sedang").stopMinPer100Km);
    const t = (level: BeginnerInput["level"]) => run({ level, restStyle: "tidur-malam" }).totalTimeS;
    expect(t("kencang")).toBeLessThan(t("sedang"));
    expect(t("sedang")).toBeLessThan(t("santai"));
  });

  it("sering-berhenti uses ride D's measured stop rate; gas-terus sleeps only via the 30 h safety rule", () => {
    expect(beginnerPreset({ level: "sedang", restStyle: "sering-berhenti" }).settings.stopMinPer100Km).toBe(FREQUENT_STOP_MIN_PER_100KM);
    const g = beginnerPreset({ level: "sedang", restStyle: "gas-terus" }).settings;
    expect(g.sleepMode).toBe("clock");
    expect(g.clockMinRidingH).toBe(48);
    expect(g.clockMaxAwakeH).toBe(30);
    expect(g.clockWake).toBe("");
    const night = run({ level: "sedang", restStyle: "tidur-malam" });
    const push = run({ level: "sedang", restStyle: "gas-terus" });
    expect(push.sleepCount).toBeLessThan(night.sleepCount);
    expect(push.sleepTimeS).toBe(push.sleepCount * 180 * 60);
    expect(push.totalTimeS).toBeLessThan(night.totalTimeS);
  });

  it("massKg sets the rider mass and is validated", () => {
    expect(beginnerPreset({ level: "sedang", restStyle: "tidur-malam", massKg: 70 }).settings.riderMassKg).toBe(70);
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", massKg: 10 })).toThrow();
  });

  it("omitting sleepHours is the same as undefined and keeps the calibrated default", () => {
    const a = beginnerPreset({ level: "sedang", restStyle: "tidur-malam" });
    const b = beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: undefined });
    expect(b).toEqual(a);
    expect(a.settings).toEqual(DEFAULT_PLANNER_SETTINGS);
    expect(a.meta.confidence).toBe("dikalibrasi");
  });

  it("any explicit sleepHours is uncalibrated; sedang + tidur-malam included", () => {
    for (const h of SLEEP_HOUR_OPTIONS) {
      const r = beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: h });
      expect(r.meta.confidence).toBe("perkiraan kasar");
      expect(r.meta.notes.join(" ")).toContain(`Tidur ${h} jam tiap malam: pilihan pengguna, belum dikalibrasi.`);
      expect(r.settings.clockWake).toBe("");
      expect(r.settings.sleepDurationMin).toBe(h * 60);
      expect(r.settings.sleepMinDurationMin).toBe(h * 60);
      expect(r.settings.sleepMaxDurationMin).toBe(h * 60);
      // Night window itself is unchanged.
      expect(r.settings.clockSleepStart).toBe(DEFAULT_PLANNER_SETTINGS.clockSleepStart);
      expect(r.settings.clockWindowH).toBe(DEFAULT_PLANNER_SETTINGS.clockWindowH);
      expect(r.settings.clockMinRidingH).toBe(DEFAULT_PLANNER_SETTINGS.clockMinRidingH);
    }
  });

  it("each sleepHours option yields that exact duration per sleep, for every rest style", () => {
    for (const restStyle of REST_STYLES)
      for (const h of SLEEP_HOUR_OPTIONS) {
        const r = run({ level: "sedang", restStyle, sleepHours: h });
        expect(r.sleepCount).toBeGreaterThan(0);
        expect(r.sleepTimeS / r.sleepCount).toBe(h * 3600);
      }
  });

  it("invalid sleepHours throws ZodError", () => {
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: 0.25 })).toThrow(ZodError);
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: 10.5 })).toThrow(ZodError);
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: 2.25 })).toThrow(ZodError);
  });

  it("sleepHours on a 0.5 h step, including 2 and 7.5, yields that exact duration", () => {
    for (const h of [2, 7.5]) {
      const r = beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: h });
      expect(r.settings.clockWake).toBe("");
      expect(r.settings.sleepDurationMin).toBe(h * 60);
      expect(r.settings.sleepMinDurationMin).toBe(h * 60);
      expect(r.settings.sleepMaxDurationMin).toBe(h * 60);
      const sim = run({ level: "sedang", restStyle: "tidur-malam", sleepHours: h });
      expect(sim.sleepCount).toBeGreaterThan(0);
      expect(sim.sleepTimeS / sim.sleepCount).toBe(h * 3600);
    }
  });

  it("manual stopMinPer100Km replaces the rest-style base and is not divided by the level factor", () => {
    for (const level of PRESET_LEVELS)
      for (const restStyle of REST_STYLES) {
        const r = beginnerPreset({ level, restStyle, stopMinPer100Km: 200 });
        expect(r.settings.stopMinPer100Km).toBe(200);
        expect(r.meta.confidence).toBe("perkiraan kasar");
        expect(r.meta.notes.join(" ")).toContain("Stop pendek 200 mnt/100 km: input pengguna.");
        expect(r.meta.notes.join(" ")).not.toContain("Sering berhenti: stop 253");
      }
    // Without a manual rate, kencang still divides the rest-style base.
    expect(beginnerPreset({ level: "kencang", restStyle: "tidur-malam" }).settings.stopMinPer100Km).not.toBe(
      beginnerPreset({ level: "sedang", restStyle: "tidur-malam" }).settings.stopMinPer100Km,
    );
  });

  it("out-of-range stopMinPer100Km throws ZodError", () => {
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", stopMinPer100Km: -1 })).toThrow(ZodError);
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", stopMinPer100Km: 601 })).toThrow(ZodError);
  });

  it("omitting stopMinPer100Km is the same as undefined and keeps the calibrated default", () => {
    const a = beginnerPreset({ level: "sedang", restStyle: "tidur-malam" });
    const b = beginnerPreset({ level: "sedang", restStyle: "tidur-malam", stopMinPer100Km: undefined });
    expect(b).toEqual(a);
    expect(a.settings).toEqual(DEFAULT_PLANNER_SETTINGS);
    expect(a.meta.confidence).toBe("dikalibrasi");
  });

  it("gas-terus + sleepHours replaces the 180 min placeholder and stays safety-only", () => {
    const unset = beginnerPreset({ level: "sedang", restStyle: "gas-terus" }).settings;
    expect(unset.sleepDurationMin).toBe(180);
    expect(unset.sleepMinDurationMin).toBe(180);
    expect(unset.sleepMaxDurationMin).toBe(DEFAULT_PLANNER_SETTINGS.sleepMaxDurationMin);
    const set = beginnerPreset({ level: "sedang", restStyle: "gas-terus", sleepHours: 6 });
    expect(set.settings.clockMinRidingH).toBe(48);
    expect(set.settings.clockWake).toBe("");
    expect(set.settings.sleepDurationMin).toBe(360);
    expect(set.settings.sleepMinDurationMin).toBe(360);
    expect(set.settings.sleepMaxDurationMin).toBe(360);
    expect(set.meta.confidence).toBe("perkiraan kasar");
    expect(set.meta.notes.join(" ")).toContain("Tidur 6 jam sekali setelah 30 jam melek: pilihan pengguna, belum dikalibrasi.");
    expect(set.meta.notes.join(" ")).not.toContain("180 menit");
  });
});
