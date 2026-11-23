/**
 * Beginner-mode presets: a few plain-language choices → full, schema-validated planner settings.
 *
 * - "sedang" = the defaults calibrated from the owner's 4 solo touring rides (see README "Kalibrasi").
 * - "santai" / "kencang" scale that rider so the elapsed time on a representative route moves by the
 *   PBP 2023 finish-time percentile ratios (P75/P50 and P25/P50). Rough estimate: see `confidence`.
 */
import { z } from "zod";
import { DEFAULT_PLANNER_SETTINGS, PlannerSettingsSchema, type PlannerSettings, type PlannerSettingsInput } from "./planner";

export type PresetLevel = "santai" | "sedang" | "kencang";
export type RestStyle = "tidur-malam" | "gas-terus" | "sering-berhenti";
export const PRESET_LEVELS: readonly PresetLevel[] = ["santai", "sedang", "kencang"];
export const REST_STYLES: readonly RestStyle[] = ["tidur-malam", "gas-terus", "sering-berhenti"];

/** Fixed sleep lengths a beginner can pick, in hours. Omit sleepHours to keep each rest style's current default. */
export const SLEEP_HOUR_OPTIONS = [1.5, 3, 4.5, 6] as const;
export const SleepHoursSchema = z.literal(SLEEP_HOUR_OPTIONS);
export type SleepHours = (typeof SLEEP_HOUR_OPTIONS)[number];

export interface BeginnerInput {
  level: PresetLevel;
  restStyle: RestStyle;
  /** Rider body mass, kg (bike 11 kg and luggage 0 kg stay at their defaults). Optional. */
  massKg?: number;
  /**
   * Optional fixed sleep length (hours). Must be one of SLEEP_HOUR_OPTIONS.
   * Undefined = current behaviour (tidur-malam / sering-berhenti: clock sleep until 05:00;
   * gas-terus: 180 min placeholder when the 30 h awake rule fires).
   */
  sleepHours?: number;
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

/** Hours → minutes used as sleepDurationMin and the clock-sleep min/max clamp (so simulate.ts applies exactly this length). */
function fixedSleepMin(hours: number): number {
  return hours * 60;
}

function parsedSleepHours(input: BeginnerInput): SleepHours | undefined {
  return input.sleepHours === undefined ? undefined : SleepHoursSchema.parse(input.sleepHours);
}

/** Settings for given inputs and a level factor (exported for the fitting script and tests). */
export function buildPresetSettings(input: BeginnerInput, k: number): PlannerSettings {
  const sleepHours = parsedSleepHours(input);
  const d = DEFAULT_PLANNER_SETTINGS;
  const stopBase = input.restStyle === "sering-berhenti" ? FREQUENT_STOP_MIN_PER_100KM : d.stopMinPer100Km;
  const s: PlannerSettingsInput = {
    ...d,
    pacingMode: "speed",
    flatSpeedKmh: Math.round(d.flatSpeedKmh * k * 10) / 10,
    stopMinPer100Km: Math.round(stopBase / k),
    sleepMode: "clock",
  };
  if (input.massKg !== undefined) s.riderMassKg = input.massKg;
  if (input.restStyle === "gas-terus") {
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
  } else if (sleepHours !== undefined) {
    // Clock window still opens at night, but wake is a fixed duration (same mapping gas-terus uses).
    const dur = fixedSleepMin(sleepHours);
    Object.assign(s, {
      clockWake: "",
      sleepDurationMin: dur,
      sleepMinDurationMin: dur,
      sleepMaxDurationMin: dur,
    });
  }
  return PlannerSettingsSchema.parse(s);
}

/** Beginner inputs → validated planner settings plus how much to trust them. */
export function beginnerPreset(input: BeginnerInput): PresetResult {
  const sleepHours = parsedSleepHours(input);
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
  if (input.restStyle === "sering-berhenti") notes.push("Sering berhenti: stop 253 mnt/100 km = ride D (terukur), bukan 130.");
  if (sleepHours !== undefined) {
    notes.push(
      input.restStyle === "gas-terus"
        ? `Tidur ${sleepHours} jam sekali setelah 30 jam melek: pilihan pengguna, belum dikalibrasi.`
        : `Tidur ${sleepHours} jam tiap malam: pilihan pengguna, belum dikalibrasi.`,
    );
  }
  // Only sedang + tidur-malam with the calibrated wake-at-05:00 default is backed by the owner's rides.
  const calibrated = input.level === "sedang" && input.restStyle === "tidur-malam" && sleepHours === undefined;
  return { settings, meta: { confidence: calibrated ? "dikalibrasi" : "perkiraan kasar", elapsedRatioTarget: ratio, sources, notes } };
}
