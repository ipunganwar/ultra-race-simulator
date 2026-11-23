import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { RHO_SEA_LEVEL, solveSpeedMs } from "../physics";
import { DEFAULT_PLANNER_SETTINGS, PlannerSettingsSchema, basePowerFromSettings, toSimulationInputs, totalMassKg } from "../planner";
import {
  CLIMB_REF_GRADE_PCT,
  CLIMB_SPEED_KMH_MAX,
  CLIMB_SPEED_KMH_MIN,
  FREQUENT_STOP_MIN_PER_100KM,
  PRESET_LEVELS,
  REST_STYLES,
  SLEEP_HOURS_NONE,
  SLEEP_HOUR_OPTIONS,
  beginnerPreset,
  climbSpeedBounds,
  climbSpeedFromSettings,
  stopRateFromTotalHours,
  totalHoursFromStopRate,
  type BeginnerInput,
} from "../presets";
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

  it("invalid sleepHours throws ZodError; 0 is accepted as no sleep", () => {
    expect(SLEEP_HOURS_NONE).toBe(0);
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: 0 })).not.toThrow();
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: 0.25 })).toThrow(ZodError);
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", sleepHours: -0.5 })).toThrow(ZodError);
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


  it("manual flatSpeedKmh is used as-is for every level and does not change stop scaling", () => {
    for (const level of PRESET_LEVELS) {
      const r = beginnerPreset({ level, restStyle: "tidur-malam", flatSpeedKmh: 22 });
      expect(r.settings.flatSpeedKmh).toBe(22);
      expect(r.meta.confidence).toBe("perkiraan kasar");
      expect(r.meta.notes.join(" ")).toContain(
        "Speed datar 22 km/j: input pengguna (speed awal waktu masih segar; fatigue menurunkannya).",
      );
      expect(r.settings.stopMinPer100Km).toBe(
        beginnerPreset({ level, restStyle: "tidur-malam" }).settings.stopMinPer100Km,
      );
    }
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 9 })).toThrow(ZodError);
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 51 })).toThrow(ZodError);
  });

  it("climbSpeedKmh converts to climbPowerPct; physics at that pct matches the input within 0.3 km/h", () => {
    const inputKmh = 10;
    const r = beginnerPreset({ level: "sedang", restStyle: "tidur-malam", climbSpeedKmh: inputKmh });
    expect(r.settings.climbPowerPct).toBe(166);
    expect(r.meta.confidence).toBe("perkiraan kasar");
    expect(r.meta.notes.join(" ")).toContain(
      `Speed tanjakan ${inputKmh} km/j di ${CLIMB_REF_GRADE_PCT}%: input pengguna, dikonversi ke tenaga tanjakan 166%.`,
    );
    const vKmh =
      solveSpeedMs({
        powerW: basePowerFromSettings(r.settings) * (r.settings.climbPowerPct / 100),
        gradePct: CLIMB_REF_GRADE_PCT,
        massKg: totalMassKg(r.settings),
        cdA: r.settings.cdA,
        crr: r.settings.crr,
        rho: RHO_SEA_LEVEL,
        drivetrainEff: 0.975,
      }) * 3.6;
    expect(Math.abs(vKmh - inputKmh)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(climbSpeedFromSettings(r.settings) - inputKmh)).toBeLessThanOrEqual(0.3);
  });

  it("climbSpeedFromSettings is the inverse of climbSpeedKmh and prefills to 1 decimal", () => {
    const inputKmh = 10;
    const r = beginnerPreset({ level: "sedang", restStyle: "tidur-malam", climbSpeedKmh: inputKmh });
    expect(climbSpeedFromSettings(r.settings)).toBe(10);
    expect(climbSpeedFromSettings(DEFAULT_PLANNER_SETTINGS)).toBe(9.6);
    expect(climbSpeedFromSettings(DEFAULT_PLANNER_SETTINGS, CLIMB_REF_GRADE_PCT)).toBe(9.6);
  });

  it("climbSpeedKmh outside the 50–200% power range throws and is not clamped", () => {
    const tooSlow = () => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", climbSpeedKmh: 3 });
    const tooFast = () => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", climbSpeedKmh: 12 });
    expect(tooSlow).toThrow(ZodError);
    expect(tooFast).toThrow(ZodError);
    try {
      tooSlow();
    } catch (e) {
      expect(e).toBeInstanceOf(ZodError);
      expect((e as ZodError).issues[0]?.message).toBe(
        "Speed tanjakan 3 km/j nggak cocok dengan speed datar 24 km/j (butuh tenaga 49% dari datar; batas 50–200%).",
      );
    }
    try {
      tooFast();
    } catch (e) {
      expect(e).toBeInstanceOf(ZodError);
      expect((e as ZodError).issues[0]?.message).toBe(
        "Speed tanjakan 12 km/j nggak cocok dengan speed datar 24 km/j (butuh tenaga 202% dari datar; batas 50–200%).",
      );
    }
    // Still the calibrated default when the throw prevented a write — and 4 km/h (65%) is accepted.
    expect(beginnerPreset({ level: "sedang", restStyle: "tidur-malam", climbSpeedKmh: 4 }).settings.climbPowerPct).toBe(65);
  });

  it("climbSpeedKmh at or above the flat speed used throws", () => {
    expect(() => beginnerPreset({ level: "sedang", restStyle: "tidur-malam", climbSpeedKmh: 24 })).toThrow(ZodError);
    expect(() =>
      beginnerPreset({ level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 22, climbSpeedKmh: 22 }),
    ).toThrow(ZodError);
    expect(() =>
      beginnerPreset({ level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 22, climbSpeedKmh: 23 }),
    ).toThrow(ZodError);
    try {
      beginnerPreset({ level: "kencang", restStyle: "tidur-malam", climbSpeedKmh: 26.2 });
      throw new Error("expected ZodError");
    } catch (e) {
      expect(e).toBeInstanceOf(ZodError);
      expect((e as ZodError).issues[0]?.message).toContain("harus lebih kecil dari speed datar 26.2 km/j");
    }
  });

  it("stopRateFromTotalHours and totalHoursFromStopRate round-trip", () => {
    expect(stopRateFromTotalHours(7.05, 325)).toBe(130);
    expect(totalHoursFromStopRate(130, 325)).toBeCloseTo(130 * 325 / 100 / 60, 10);
    expect(stopRateFromTotalHours(totalHoursFromStopRate(200, 400), 400)).toBe(200);
    expect(stopRateFromTotalHours(0, 200)).toBe(0);
  });

  it("stop helpers reject km 0, NaN hours, and a rate above 600", () => {
    expect(() => stopRateFromTotalHours(2, 0)).toThrow(ZodError);
    expect(() => totalHoursFromStopRate(130, 0)).toThrow(ZodError);
    expect(() => stopRateFromTotalHours(Number.NaN, 100)).toThrow(ZodError);
    expect(() => stopRateFromTotalHours(2, Number.POSITIVE_INFINITY)).toThrow(ZodError);
    try {
      stopRateFromTotalHours(6, 50);
      throw new Error("expected ZodError");
    } catch (e) {
      expect(e).toBeInstanceOf(ZodError);
      const message = (e as ZodError).issues[0]?.message ?? "";
      expect(message).toContain("720");
      expect(message).toContain("600");
      expect(message).toBe("6 jam istirahat di rute 50 km sama dengan 720 menit/100 km (batas 0–600).");
    }
  });

  it("omitting flatSpeedKmh and climbSpeedKmh is the same as undefined and keeps the calibrated default", () => {
    const a = beginnerPreset({ level: "sedang", restStyle: "tidur-malam" });
    const b = beginnerPreset({
      level: "sedang",
      restStyle: "tidur-malam",
      flatSpeedKmh: undefined,
      climbSpeedKmh: undefined,
    });
    expect(b).toEqual(a);
    expect(a.settings).toEqual(DEFAULT_PLANNER_SETTINGS);
    expect(a.meta.confidence).toBe("dikalibrasi");
  });



  it("climbSpeedBounds for the default input is 3.1–11.9 km/h", () => {
    expect(climbSpeedBounds({ level: "sedang", restStyle: "tidur-malam" })).toEqual({ minKmh: 3.1, maxKmh: 11.9 });
  });

  it("climbSpeedBounds is exactly the range beginnerPreset accepts, at 0.1 km/h steps", () => {
    const cases: BeginnerInput[] = [
      { level: "sedang", restStyle: "tidur-malam" },
      { level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 18 },
      { level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 30 },
      { level: "sedang", restStyle: "tidur-malam", massKg: 70 },
    ];
    for (const input of cases) {
      const { minKmh, maxKmh } = climbSpeedBounds(input);
      const minT = Math.round(minKmh * 10);
      const maxT = Math.round(maxKmh * 10);
      for (let t = minT; t <= maxT; t++) {
        const v = Number((t / 10).toFixed(1));
        expect(() => beginnerPreset({ ...input, climbSpeedKmh: v }), `${JSON.stringify(input)} v=${v}`).not.toThrow();
      }
      const below = Number(((minT - 1) / 10).toFixed(1));
      const above = Number(((maxT + 1) / 10).toFixed(1));
      if (below >= CLIMB_SPEED_KMH_MIN && below <= CLIMB_SPEED_KMH_MAX) {
        expect(() => beginnerPreset({ ...input, climbSpeedKmh: below })).toThrow(ZodError);
      }
      if (above >= CLIMB_SPEED_KMH_MIN && above <= CLIMB_SPEED_KMH_MAX) {
        expect(() => beginnerPreset({ ...input, climbSpeedKmh: above })).toThrow(ZodError);
      }
    }
  });

  it("climbSpeedBounds ignores input.climbSpeedKmh, even when that value is invalid", () => {
    const base = { level: "sedang" as const, restStyle: "tidur-malam" as const };
    const expected = climbSpeedBounds(base);
    expect(climbSpeedBounds({ ...base, climbSpeedKmh: 10 })).toEqual(expected);
    expect(climbSpeedBounds({ ...base, climbSpeedKmh: 99 })).toEqual(expected);
  });

  it("climbSpeedBounds throws the same ZodError as beginnerPreset for an invalid flat speed", () => {
    const input: BeginnerInput = { level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 9 };
    const fromPreset = (() => {
      try {
        beginnerPreset(input);
        throw new Error("expected ZodError");
      } catch (e) {
        return e;
      }
    })();
    const fromBounds = (() => {
      try {
        climbSpeedBounds(input);
        throw new Error("expected ZodError");
      } catch (e) {
        return e;
      }
    })();
    expect(fromPreset).toBeInstanceOf(ZodError);
    expect(fromBounds).toBeInstanceOf(ZodError);
    expect((fromBounds as ZodError).issues).toEqual((fromPreset as ZodError).issues);
    expect(() => climbSpeedBounds({ level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 51 })).toThrow(ZodError);
  });

  it("climbSpeedBounds throws when no 0.1-step climb speed is valid", () => {
    const input: BeginnerInput = { level: "sedang", restStyle: "tidur-malam", flatSpeedKmh: 10 };
    expect(() => climbSpeedBounds(input)).toThrow(ZodError);
    try {
      climbSpeedBounds(input);
    } catch (e) {
      expect(e).toBeInstanceOf(ZodError);
      expect((e as ZodError).issues[0]?.message).toContain("Tidak ada speed tanjakan yang cocok dengan speed datar 10 km/j");
    }
  });



  it("sleepHours 0 means no sleep (sleepMode none) for every rest style, including gas-terus", () => {
    const note =
      "Tanpa tidur: pilihan pengguna. Aturan aman 30 jam melek dimatikan. Data kalibrasi cuma punya satu ride tanpa tidur (ride D, 233 km), jadi akurasi untuk ride panjang tanpa tidur belum diketahui.";
    for (const restStyle of REST_STYLES) {
      const r = beginnerPreset({ level: "sedang", restStyle, sleepHours: SLEEP_HOURS_NONE });
      expect(r.settings.sleepMode).toBe("none");
      expect(r.meta.confidence).toBe("perkiraan kasar");
      expect(r.meta.notes).toContain(note);
      expect(r.meta.notes.join(" ")).not.toContain("180 menit");
      expect(r.meta.notes.join(" ")).not.toContain("Tidur 0 jam");
      // The 30 h safety rule is a clock-mode setting; sleepMode "none" is what turns it off.
      const sim = run({ level: "sedang", restStyle, sleepHours: 0 });
      // Same field the web reads: out.scenarios.base.sleepCount (and sleepTimeS).
      expect(sim.sleepCount).toBe(0);
      expect(sim.sleepTimeS).toBe(0);
    }
  });

  it("sleepHours 0 keeps sleep duration and clock fields at planner defaults for every rest style", () => {
    const d = DEFAULT_PLANNER_SETTINGS;
    const fields = [
      "sleepDurationMin",
      "sleepMinDurationMin",
      "sleepMaxDurationMin",
      "clockWake",
      "clockMinRidingH",
      "clockMaxAwakeH",
    ] as const;
    for (const restStyle of REST_STYLES) {
      const r = beginnerPreset({ level: "sedang", restStyle, sleepHours: 0 });
      expect(r.settings.sleepMode).toBe("none");
      for (const key of fields) expect(r.settings[key], `${restStyle} ${key}`).toBe(d[key]);
    }
  });

  it("sleepHours 0 leaves short-stop time unchanged vs the same input with sleep", () => {
    for (const restStyle of REST_STYLES) {
      const none = beginnerPreset({ level: "sedang", restStyle, sleepHours: 0 });
      const slept = beginnerPreset({ level: "sedang", restStyle, sleepHours: 3 });
      expect(none.settings.stopMinPer100Km).toBe(slept.settings.stopMinPer100Km);
      expect(run({ level: "sedang", restStyle, sleepHours: 0 }).stopTimeS).toBe(
        run({ level: "sedang", restStyle, sleepHours: 3 }).stopTimeS,
      );
    }
  });

  it("sleepHours 0.5 and above keep the previous clock-sleep mapping", () => {
    const hours = [0.5, 1, 1.5, 3, 4.5, 6, 7.5, 10];
    for (const restStyle of REST_STYLES) {
      for (const h of hours) {
        const r = beginnerPreset({ level: "sedang", restStyle, sleepHours: h });
        expect(r.settings.sleepMode).toBe("clock");
        expect(r.settings.clockWake).toBe("");
        expect(r.settings.sleepDurationMin).toBe(h * 60);
        expect(r.settings.sleepMinDurationMin).toBe(h * 60);
        expect(r.settings.sleepMaxDurationMin).toBe(h * 60);
        expect(r.settings.clockMaxAwakeH).toBe(30);
        expect(r.settings.clockMinRidingH).toBe(restStyle === "gas-terus" ? 48 : DEFAULT_PLANNER_SETTINGS.clockMinRidingH);
        expect(r.settings.stopMinPer100Km).toBe(restStyle === "sering-berhenti" ? 253 : 130);
        expect(r.meta.confidence).toBe("perkiraan kasar");
        expect(r.meta.notes.join(" ")).toContain(
          restStyle === "gas-terus"
            ? `Tidur ${h} jam sekali setelah 30 jam melek: pilihan pengguna, belum dikalibrasi.`
            : `Tidur ${h} jam tiap malam: pilihan pengguna, belum dikalibrasi.`,
        );
        const sim = run({ level: "sedang", restStyle, sleepHours: h });
        expect(sim.sleepCount).toBeGreaterThan(0);
        expect(sim.sleepTimeS / sim.sleepCount).toBe(h * 3600);
      }
    }
  });

});
