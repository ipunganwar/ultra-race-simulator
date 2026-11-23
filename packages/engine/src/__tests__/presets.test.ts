import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNER_SETTINGS, PlannerSettingsSchema, toSimulationInputs } from "../planner";
import { FREQUENT_STOP_MIN_PER_100KM, PRESET_LEVELS, REST_STYLES, beginnerPreset, type BeginnerInput } from "../presets";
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
});
