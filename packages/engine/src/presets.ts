/**
 * Beginner-mode presets: a few plain-language choices → full, schema-validated planner settings.
 *
 * - "sedang" = the defaults calibrated from the owner's 4 solo touring rides (see README "Kalibrasi").
 * - "santai" / "kencang" scale that rider so the elapsed time on a representative route moves by the
 *   PBP 2023 finish-time percentile ratios (P75/P50 and P25/P50). Rough estimate: see `confidence`.
 */
import { z, ZodError } from "zod";
import { RHO_SEA_LEVEL, powerForSpeedW, solveSpeedMs } from "./physics";
import {
  DEFAULT_PLANNER_SETTINGS,
  PlannerSettingsSchema,
  basePowerFromSettings,
  totalMassKg,
  type PlannerSettings,
  type PlannerSettingsInput,
} from "./planner";

export type PresetLevel = "santai" | "sedang" | "kencang";
export type RestStyle = "tidur-malam" | "gas-terus" | "sering-berhenti";
export const PRESET_LEVELS: readonly PresetLevel[] = ["santai", "sedang", "kencang"];
export const REST_STYLES: readonly RestStyle[] = ["tidur-malam", "gas-terus", "sering-berhenti"];

/** Chip suggestions for a fixed sleep length, in hours. 0 (no sleep) is valid but is not in this list. */
export const SLEEP_HOUR_OPTIONS = [1.5, 3, 4.5, 6] as const;
/** `sleepHours: 0` = no sleep at all (sleepMode "none"); not a 0-minute clock sleep. */
export const SLEEP_HOURS_NONE = 0;
/** Inclusive bounds for a user-typed sleep length, in hours. 0 = no sleep (`SLEEP_HOURS_NONE`). */
export const SLEEP_HOURS_MIN = 0;
export const SLEEP_HOURS_MAX = 10;
export const SLEEP_HOURS_STEP = 0.5;
// 10 h = 600 min: within PlannerSettingsSchema sleepDurationMin (max 720) and sleep min/max duration (max 1440).
export const SleepHoursSchema = z
  .number()
  .min(SLEEP_HOURS_MIN, {
    message: "Tidur harus 0 (tanpa tidur) atau antara 0,5 dan 10 jam, kelipatan 0,5.",
  })
  .max(SLEEP_HOURS_MAX, {
    message: "Tidur harus 0 (tanpa tidur) atau antara 0,5 dan 10 jam, kelipatan 0,5.",
  })
  .refine((h) => Math.abs(h / SLEEP_HOURS_STEP - Math.round(h / SLEEP_HOURS_STEP)) < 1e-9, {
    message: "Tidur harus 0 (tanpa tidur) atau kelipatan 0,5 jam.",
  });
export type SleepHours = z.infer<typeof SleepHoursSchema>;

/** Reference grade (%) for a user-typed climb speed. 5% is a typical moderate climb, not a fit result. */
export const CLIMB_REF_GRADE_PCT = 5;
/** Inclusive bounds for a user-typed climb speed, km/h (on CLIMB_REF_GRADE_PCT). */
export const CLIMB_SPEED_KMH_MIN = 3;
export const CLIMB_SPEED_KMH_MAX = 30;
export const ClimbSpeedKmhSchema = z.number().min(CLIMB_SPEED_KMH_MIN).max(CLIMB_SPEED_KMH_MAX);
export type ClimbSpeedKmh = z.infer<typeof ClimbSpeedKmhSchema>;

/** Same drivetrain efficiency as `basePowerFromSettings`. */
const DRIVETRAIN_EFF = 0.975;

export interface BeginnerInput {
  level: PresetLevel;
  restStyle: RestStyle;
  /** Rider body mass, kg (bike 11 kg and luggage 0 kg stay at their defaults). Optional. */
  massKg?: number;
  /**
   * Optional short-stop minutes per 100 km. When set, replaces the rest-style base and is used
   * as-is (not divided by the level factor). Validated with PlannerSettingsSchema.stopMinPer100Km.
   */
  stopMinPer100Km?: number;
  /**
   * Optional fixed sleep length (hours). 0 (`SLEEP_HOURS_NONE`) = no sleep (sleepMode "none");
   * otherwise a multiple of SLEEP_HOURS_STEP from 0.5 to SLEEP_HOURS_MAX. Undefined = current
   * behaviour (tidur-malam / sering-berhenti: clock sleep until 05:00; gas-terus: 180 min
   * placeholder when the 30 h awake rule fires).
   */
  sleepHours?: number;
  /**
   * Optional flat-road speed at the START of the event (km/h). When set, replaces the
   * level-scaled flat speed and is used as-is (the level factor is not applied to speed).
   * Validated with PlannerSettingsSchema.flatSpeedKmh. Level still scales stops unless
   * stopMinPer100Km is also set.
   */
  flatSpeedKmh?: number;
  /**
   * Optional typical speed (km/h) on a CLIMB_REF_GRADE_PCT climb. Converted to climbPowerPct
   * from the power needed at that speed vs basePowerFromSettings (after flat speed and mass).
   * Must be in ClimbSpeedKmhSchema and strictly below the flat speed that will be used.
   * Out-of-range resulting power percentages throw (they are not clamped).
   */
  climbSpeedKmh?: number;
}

export interface PresetMeta {
  /** "dikalibrasi" = straight from the owner's rides; "perkiraan kasar" = scaled with outside data or placeholder. */
  confidence: "dikalibrasi" | "perkiraan kasar";
  /** Target elapsed-time ratio vs "sedang" (1 for sedang). */
  elapsedRatioTarget: number;
  sources: string[];
  notes: string[];
}

export interface PresetResult {
  settings: PlannerSettings;
  meta: PresetMeta;
}

/**
 * PBP 2023 finish-time spread. Source: Audax Club Parisien, official "Palmarès Paris-Brest-Paris
 * Randonneur 2023" spreadsheet (linked from audax-club-parisien.com), accessed 2026-11-23.
 * Filter: machine "VE" (solo bike), homologated (numeric time), 90 h start group (inferred from the
 * frame-plate letter: letters F–U, whose times never exceed 90:00). N = 3033 of 4176 starters.
 * P25 = 80.45 h, P50 = 86.28 h, P75 = 88.02 h. Only these aggregates are kept; no per-rider data.
 * Caveat: the slow tail is cut off by the 90 h limit (27 % of starters not homologated), so the
 * P75/P50 ratio understates how much slower a relaxed rider can be.
 */
export const PBP2023_90H = { n: 3033, p25OverP50: 0.9324, p75OverP50: 1.0202 } as const;

/**
 * Speed/stop factor per level, found by bisection with `scripts/presets-fit.ts` on the owner's 581 km
 * ride (real start time, Asia/Jakarta, "tidur-malam") so that elapsed / elapsed(sedang) hits the PBP
 * ratio: flat speed × k, stop minutes per 100 km ÷ k.
 */
export const LEVEL_FACTOR: Record<PresetLevel, number> = { santai: 0.977, sedang: 1, kencang: 1.09 };

/** Ride D (233 km, solo touring): measured non-sleep stops 252.8 min/100 km vs the 130 default. */
export const FREQUENT_STOP_MIN_PER_100KM = 253;
/** "gas-terus": sleep only when the 30 h awake safety rule forces it, for a short fixed time. */
const PUSH_ON_SLEEP_MIN = 180;

const SOURCES = {
  rides: "4 ride touring solo pemilik (218/581/499/233 km), pnpm calibrate, leave-one-out",
  pbp: `PBP 2023 palmarès resmi (ACP), VE homologated, grup 90 jam, N=${PBP2023_90H.n}, diakses 2026-11-23`,
};

function zodFail(path: string, message: string): never {
  throw new ZodError([{ code: "custom", path: [path], message }]);
}

/** Hours → minutes used as sleepDurationMin and the clock-sleep min/max clamp (so simulate.ts applies exactly this length). */
function fixedSleepMin(hours: number): number {
  return hours * 60;
}

function parsedSleepHours(input: BeginnerInput): SleepHours | undefined {
  return input.sleepHours === undefined ? undefined : SleepHoursSchema.parse(input.sleepHours);
}

function parsedStopMinPer100Km(input: BeginnerInput): number | undefined {
  return input.stopMinPer100Km === undefined
    ? undefined
    : PlannerSettingsSchema.shape.stopMinPer100Km.parse(input.stopMinPer100Km);
}

function parsedFlatSpeedKmh(input: BeginnerInput): number | undefined {
  return input.flatSpeedKmh === undefined
    ? undefined
    : PlannerSettingsSchema.shape.flatSpeedKmh.parse(input.flatSpeedKmh);
}

function parsedClimbSpeedKmh(input: BeginnerInput): number | undefined {
  return input.climbSpeedKmh === undefined ? undefined : ClimbSpeedKmhSchema.parse(input.climbSpeedKmh);
}

function physicsParams(s: PlannerSettings): {
  massKg: number;
  cdA: number;
  crr: number;
  rho: number;
  drivetrainEff: number;
} {
  return { massKg: totalMassKg(s), cdA: s.cdA, crr: s.crr, rho: RHO_SEA_LEVEL, drivetrainEff: DRIVETRAIN_EFF };
}

/** Integer climbPowerPct implied by a climb speed on CLIMB_REF_GRADE_PCT, given settings (flat + mass already applied). */
function climbPowerPctFromClimbSpeed(climbSpeedKmh: number, settings: PlannerSettings): number {
  const climbW = powerForSpeedW(climbSpeedKmh / 3.6, { ...physicsParams(settings), gradePct: CLIMB_REF_GRADE_PCT });
  return Math.round((100 * climbW) / basePowerFromSettings(settings));
}

/**
 * Steady-state speed (km/h, 1 decimal) the model gives at `gradePct` at event start (no fatigue):
 * basePowerFromSettings × climbPowerPct/100, total mass, sea-level air, drivetrain 0.975.
 * Inverse of the beginner-preset climbSpeedKmh → climbPowerPct mapping (up to integer-% and 1-decimal rounding).
 */
export function climbSpeedFromSettings(settings: PlannerSettings, gradePct = CLIMB_REF_GRADE_PCT): number {
  const vMs = solveSpeedMs({
    ...physicsParams(settings),
    powerW: basePowerFromSettings(settings) * (settings.climbPowerPct / 100),
    gradePct,
  });
  return Math.round(vMs * 3.6 * 10) / 10;
}

/** Same conversion the climbSpeedKmh validator uses: integer % at CLIMB_REF_GRADE_PCT, plus the flat/range checks. */
function evaluateClimbSpeed(
  climbSpeedKmh: number,
  flatSpeedKmh: number,
  settings: PlannerSettings,
): { ok: true; pct: number } | { ok: false; reason: "flat" | "power"; pct: number } {
  const pct = climbPowerPctFromClimbSpeed(climbSpeedKmh, settings);
  if (!(climbSpeedKmh < flatSpeedKmh)) return { ok: false, reason: "flat", pct };
  if (!PlannerSettingsSchema.shape.climbPowerPct.safeParse(pct).success) {
    return { ok: false, reason: "power", pct };
  }
  return { ok: true, pct };
}

function applyClimbSpeed(climbSpeedKmh: number, flatSpeedKmh: number, settings: PlannerSettings): number {
  const result = evaluateClimbSpeed(climbSpeedKmh, flatSpeedKmh, settings);
  if (result.ok) return result.pct;
  if (result.reason === "flat") {
    zodFail(
      "climbSpeedKmh",
      `Speed tanjakan ${climbSpeedKmh} km/j harus lebih kecil dari speed datar ${flatSpeedKmh} km/j.`,
    );
  }
  zodFail(
    "climbSpeedKmh",
    `Speed tanjakan ${climbSpeedKmh} km/j nggak cocok dengan speed datar ${flatSpeedKmh} km/j (butuh tenaga ${result.pct}% dari datar; batas 50–200%).`,
  );
}

function tenthsKmh(t: number): number {
  return Number((t / 10).toFixed(1));
}

/** Whether beginnerPreset would accept this climbSpeedKmh once the 3–30 km/h schema has passed. */
function climbSpeedWouldBeAccepted(climbSpeedKmh: number, settings: PlannerSettings): boolean {
  return ClimbSpeedKmhSchema.safeParse(climbSpeedKmh).success && evaluateClimbSpeed(climbSpeedKmh, settings.flatSpeedKmh, settings).ok;
}

/**
 * Inclusive range of climb speeds (km/h, multiples of 0.1) that `beginnerPreset` would accept for
 * `climbSpeedKmh` with this input. Ignores `input.climbSpeedKmh`. Uses the same settings (flat speed
 * after override or level scaling, mass, etc.) and the same conversion as the validator.
 * Invalid base input (for example a bad flatSpeedKmh) throws the same ZodError `beginnerPreset` would.
 * If no 0.1-step value is valid, throws a ZodError rather than returning min > max.
 */
export function climbSpeedBounds(input: BeginnerInput): { minKmh: number; maxKmh: number } {
  const { climbSpeedKmh: _ignored, ...base } = input;
  const settings = buildPresetSettings(base, LEVEL_FACTOR[input.level]);
  let minKmh: number | undefined;
  let maxKmh: number | undefined;
  for (let t = Math.round(CLIMB_SPEED_KMH_MIN * 10); t <= Math.round(CLIMB_SPEED_KMH_MAX * 10); t++) {
    const v = tenthsKmh(t);
    if (climbSpeedWouldBeAccepted(v, settings)) {
      if (minKmh === undefined) minKmh = v;
      maxKmh = v;
    }
  }
  if (minKmh === undefined || maxKmh === undefined) {
    zodFail(
      "climbSpeedKmh",
      `Tidak ada speed tanjakan yang cocok dengan speed datar ${settings.flatSpeedKmh} km/j (harus ${CLIMB_SPEED_KMH_MIN}–${CLIMB_SPEED_KMH_MAX} km/j, lebih kecil dari speed datar, dan tenaga 50–200% di tanjakan ${CLIMB_REF_GRADE_PCT}%).`,
    );
  }
  return { minKmh, maxKmh };
}

/**
 * Convert a user-typed total short-stop duration (hours, excluding sleep) on a route into
 * minutes per 100 km, rounded to an integer. The engine does not know the route here.
 * Rejects non-finite inputs and distanceKm ≤ 0. The resulting rate must pass
 * PlannerSettingsSchema.stopMinPer100Km (0–600); out-of-range values throw, they are not clamped.
 */
export function stopRateFromTotalHours(totalHours: number, distanceKm: number): number {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
    zodFail("distanceKm", "Jarak harus lebih dari 0 km.");
  }
  if (!Number.isFinite(totalHours) || totalHours < 0) {
    zodFail("totalHours", "Jam istirahat harus angka 0 atau lebih.");
  }
  const rate = Math.round((totalHours * 60 * 100) / distanceKm);
  const parsed = PlannerSettingsSchema.shape.stopMinPer100Km.safeParse(rate);
  if (!parsed.success) {
    zodFail(
      "totalHours",
      `${totalHours} jam istirahat di rute ${distanceKm} km sama dengan ${rate} menit/100 km (batas 0–600).`,
    );
  }
  return parsed.data;
}

/**
 * Inverse of `stopRateFromTotalHours`: short-stop hours implied by a minutes-per-100-km rate on a route.
 * Rejects non-finite inputs and distanceKm ≤ 0. The rate is validated with PlannerSettingsSchema.stopMinPer100Km.
 */
export function totalHoursFromStopRate(rate: number, distanceKm: number): number {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
    zodFail("distanceKm", "Jarak harus lebih dari 0 km.");
  }
  if (!Number.isFinite(rate)) {
    zodFail("rate", "Stop pendek (menit/100 km) tidak valid.");
  }
  const parsed = PlannerSettingsSchema.shape.stopMinPer100Km.parse(rate);
  return (parsed * distanceKm) / 100 / 60;
}

/** Settings for given inputs and a level factor (exported for the fitting script and tests). */
export function buildPresetSettings(input: BeginnerInput, k: number): PlannerSettings {
  const sleepHours = parsedSleepHours(input);
  const stopMinPer100Km = parsedStopMinPer100Km(input);
  const flatSpeedKmh = parsedFlatSpeedKmh(input);
  const climbSpeedKmh = parsedClimbSpeedKmh(input);
  const d = DEFAULT_PLANNER_SETTINGS;
  const stopBase = input.restStyle === "sering-berhenti" ? FREQUENT_STOP_MIN_PER_100KM : d.stopMinPer100Km;
  const noSleep = sleepHours === SLEEP_HOURS_NONE;
  const s: PlannerSettingsInput = {
    ...d,
    pacingMode: "speed",
    // Manual flat speed is the user's own number: do not multiply by the level factor.
    flatSpeedKmh: flatSpeedKmh ?? Math.round(d.flatSpeedKmh * k * 10) / 10,
    // Manual rate is the user's own number: do not divide by the level factor.
    stopMinPer100Km: stopMinPer100Km ?? Math.round(stopBase / k),
    // 0 hours = no sleep at all (sleepMode "none"). Leave duration and clock fields at defaults
    // so a later switch to clock mode in Lengkap does not inherit 0-minute sleeps or gas-terus overrides.
    sleepMode: noSleep ? "none" : "clock",
  };
  if (input.massKg !== undefined) s.riderMassKg = input.massKg;
  if (!noSleep && input.restStyle === "gas-terus") {
    const dur = sleepHours === undefined ? PUSH_ON_SLEEP_MIN : fixedSleepMin(sleepHours);
    Object.assign(s, {
      clockMinRidingH: 48, // the night window never triggers…
      clockMaxAwakeH: d.clockMaxAwakeH, // …only the 30 h safety rule does
      clockWake: "", // fixed duration instead of "until 05:00"
      sleepDurationMin: dur,
      sleepMinDurationMin: dur,
      // Only pin the max clamp when the user picked a length; leave the default (600) for the 180 min placeholder.
      ...(sleepHours === undefined ? {} : { sleepMaxDurationMin: dur }),
    });
  } else if (!noSleep && sleepHours !== undefined) {
    // Clock window still opens at night, but wake is a fixed duration (same mapping gas-terus uses).
    const dur = fixedSleepMin(sleepHours);
    Object.assign(s, {
      clockWake: "",
      sleepDurationMin: dur,
      sleepMinDurationMin: dur,
      sleepMaxDurationMin: dur,
    });
  }
  const withFlatAndMass = PlannerSettingsSchema.parse(s);
  if (climbSpeedKmh !== undefined) {
    s.climbPowerPct = applyClimbSpeed(climbSpeedKmh, withFlatAndMass.flatSpeedKmh, withFlatAndMass);
  }
  return PlannerSettingsSchema.parse(s);
}

/** Beginner inputs → validated planner settings plus how much to trust them. */
export function beginnerPreset(input: BeginnerInput): PresetResult {
  const sleepHours = parsedSleepHours(input);
  const stopMinPer100Km = parsedStopMinPer100Km(input);
  const flatSpeedKmh = parsedFlatSpeedKmh(input);
  const climbSpeedKmh = parsedClimbSpeedKmh(input);
  const k = LEVEL_FACTOR[input.level];
  const settings = buildPresetSettings(input, k);
  const ratio = input.level === "santai" ? PBP2023_90H.p75OverP50 : input.level === "kencang" ? PBP2023_90H.p25OverP50 : 1;
  const notes: string[] = [];
  const sources = [SOURCES.rides];
  if (input.level !== "sedang") {
    sources.push(SOURCES.pbp);
    notes.push(
      input.level === "santai"
        ? "Santai = finish time P75 PBP 2023 (grup 90 jam) relatif ke median; ekor lambat terpotong batas 90 jam, jadi ini batas bawah."
        : "Kencang = finish time P25 PBP 2023 (grup 90 jam) relatif ke median.",
    );
  }
  if (input.restStyle === "gas-terus" && sleepHours === undefined)
    notes.push("Gas terus: tidur hanya kalau sudah melek 30 jam, 180 menit (placeholder). Ride D: 22 jam melek tanpa tidur; ride C gas terus di malam kedua.");
  if (input.restStyle === "sering-berhenti" && stopMinPer100Km === undefined)
    notes.push("Sering berhenti: stop 253 mnt/100 km = ride D (terukur), bukan 130.");
  if (stopMinPer100Km !== undefined) notes.push(`Stop pendek ${stopMinPer100Km} mnt/100 km: input pengguna.`);
  if (sleepHours === SLEEP_HOURS_NONE) {
    notes.push(
      "Tanpa tidur: pilihan pengguna. Aturan aman 30 jam melek dimatikan. Data kalibrasi cuma punya satu ride tanpa tidur (ride D, 233 km), jadi akurasi untuk ride panjang tanpa tidur belum diketahui.",
    );
  } else if (sleepHours !== undefined) {
    notes.push(
      input.restStyle === "gas-terus"
        ? `Tidur ${sleepHours} jam sekali setelah 30 jam melek: pilihan pengguna, belum dikalibrasi.`
        : `Tidur ${sleepHours} jam tiap malam: pilihan pengguna, belum dikalibrasi.`,
    );
  }
  if (flatSpeedKmh !== undefined)
    notes.push(
      `Speed datar ${flatSpeedKmh} km/j: input pengguna (speed awal waktu masih segar; fatigue menurunkannya).`,
    );
  if (climbSpeedKmh !== undefined)
    notes.push(
      `Speed tanjakan ${climbSpeedKmh} km/j di ${CLIMB_REF_GRADE_PCT}%: input pengguna, dikonversi ke tenaga tanjakan ${settings.climbPowerPct}%.`,
    );
  // Only sedang + tidur-malam with the calibrated wake-at-05:00 default (and no manual overrides)
  // is backed by the owner's rides.
  const calibrated =
    input.level === "sedang" &&
    input.restStyle === "tidur-malam" &&
    sleepHours === undefined &&
    stopMinPer100Km === undefined &&
    flatSpeedKmh === undefined &&
    climbSpeedKmh === undefined;
  return { settings, meta: { confidence: calibrated ? "dikalibrasi" : "perkiraan kasar", elapsedRatioTarget: ratio, sources, notes } };
}
