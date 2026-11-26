import {
  CLIMB_SPEED_KMH_MAX,
  CLIMB_SPEED_KMH_MIN,
  ClimbSpeedKmhSchema,
  DEFAULT_PLANNER_SETTINGS,
  PRESET_LEVELS,
  PlannerSettingsSchema,
  REST_STYLES,
  SLEEP_HOURS_MAX,
  SLEEP_HOURS_NONE,
  SLEEP_HOURS_STEP,
  SLEEP_HOUR_OPTIONS,
  SleepHoursSchema,
  beginnerPreset,
  type BeginnerInput,
  type PlannerSettings,
  type PresetLevel,
  type PresetMeta,
  type PresetResult,
  type RestStyle,
} from "@urs/engine";
import { tryEngine, zodMessage } from "../engineResult";

export const LEVEL_LABELS: Record<PresetLevel, { title: string; hint: string }> = {
  santai: { title: "Santai", hint: "lebih pelan, banyak menikmati jalan" },
  sedang: { title: "Sedang", hint: "ritme touring biasa" },
  kencang: { title: "Kencang", hint: "lebih cepat, kejar waktu" },
};

export const REST_LABELS: Record<RestStyle, { title: string; hint: string }> = {
  "tidur-malam": { title: "Tidur malam", hint: "berhenti tidur waktu malam" },
  "gas-terus": { title: "Gas terus", hint: "tidur hanya kalau sudah melek sangat lama" },
  "sering-berhenti": { title: "Berhenti sering", hint: "banyak istirahat pendek" },
};

/** Level × rest-style combos the engine marks as calibrated (asked from the engine, never hard-coded). */
export const CALIBRATED_COMBOS: string = PRESET_LEVELS.flatMap((level) =>
  REST_STYLES.filter((restStyle) => beginnerPreset({ level, restStyle }).meta.confidence === "dikalibrasi").map(
    (restStyle) => `${LEVEL_LABELS[level].title} + ${REST_LABELS[restStyle].title}`,
  ),
).join(", ");

export type SleepChip = (typeof SLEEP_HOUR_OPTIONS)[number];

/**
 * Gas terus has no "Sampai pagi": its default is the engine's own fixed sleep (the preset without sleepHours),
 * snapped to the nearest chip (180 min → 3 jam). Sent explicitly as sleepHours so the chip the rider sees is
 * exactly what the engine gets and what is stored.
 */
export const PUSH_ON_DEFAULT: SleepChip = (() => {
  const h = beginnerPreset({ level: "sedang", restStyle: "gas-terus" }).settings.sleepDurationMin / 60;
  return SLEEP_HOUR_OPTIONS.reduce<SleepChip>((best, o) => (Math.abs(o - h) < Math.abs(best - h) ? o : best), SLEEP_HOUR_OPTIONS[0]);
})();

/**
 * Sleep sub-choice: "none" = Tanpa tidur (sleepHours SLEEP_HOURS_NONE), "pagi" = no sleepHours (engine's clock sleep
 * until morning), a chip value, or "manual" (Atur sendiri).
 */
export type SleepChoice = "none" | "pagi" | "manual" | SleepChip;

/** Smallest real sleep length the engine accepts (0 means no sleep, then steps of SLEEP_HOURS_STEP). */
export const SLEEP_HOURS_MIN_POSITIVE = SLEEP_HOURS_NONE + SLEEP_HOURS_STEP;
export const defaultChoice = (r: RestStyle): SleepChoice => (r === "gas-terus" ? PUSH_ON_DEFAULT : "pagi");
/** Sleeps this short or shorter get the "siapin cadangan waktu" hint (agreed threshold, in hours). */
export const SHORT_SLEEP_MAX_H = 3;

/** Engine schemas with the `.default()` unwrapped, so an empty field can never silently become a number. */
export const MassSchema = PlannerSettingsSchema.shape.riderMassKg.unwrap();
export const FlatSpeedSchema = PlannerSettingsSchema.shape.flatSpeedKmh.unwrap();
export const StopRateSchema = PlannerSettingsSchema.shape.stopMinPer100Km.unwrap();

export const fmtNum = (n: number): string => n.toLocaleString("id-ID");
export const fmtHours = (h: number): string => `${fmtNum(h)} jam`;
/** Value for a native number input (always "." decimal), rounded to 0.1. */
export const inputNum = (n: number): string => String(Math.round(n * 10) / 10);

/** Text field → number; empty (or whitespace) is `undefined`, never `Number("") === 0`. */
export const parseField = (raw: string): number | undefined => (raw.trim() === "" ? undefined : Number(raw));

export function describedBy(...idsList: (string | false | null | undefined)[]): string | undefined {
  return idsList.filter(Boolean).join(" ") || undefined;
}

/**
 * Atur sendiri sleep prefill: the chip the rider had, else the engine's own sleep for this preset when it is a
 * fixed duration (clockWake "" → sleepDurationMin), snapped to SLEEP_HOURS_STEP and clamped to MIN..MAX.
 * "Sampai pagi" (tidur-malam / sering-berhenti) wakes at clockWake, so its length varies per night and
 * sleepDurationMin is only the no-start-time fallback: no honest single number → leave it empty (= preset).
 */
export function prefillSleep(choice: SleepChoice, level: PresetLevel, restStyle: RestStyle): string {
  if (typeof choice === "number") return String(choice);
  if (choice === "none") return String(SLEEP_HOURS_NONE);
  const r = tryEngine(() => beginnerPreset({ level, restStyle }).settings);
  if (!r.ok) return "";
  const s = r.value;
  if (s.sleepMode !== "clock" || s.clockWake !== "") return "";
  const snapped = Math.round(s.sleepDurationMin / 60 / SLEEP_HOURS_STEP) * SLEEP_HOURS_STEP;
  return String(Math.min(SLEEP_HOURS_MAX, Math.max(SLEEP_HOURS_MIN_POSITIVE, snapped)));
}

/**
 * Flat speed the engine gives a level (question 3 prefill for "Atur sendiri"). Level only scales the default flat
 * speed and the stop rate; the flat speed does not depend on rest style or mass. "" when the engine refuses.
 */
export function presetFlat(level: PresetLevel, restStyle: RestStyle): string {
  const r = tryEngine(() => beginnerPreset({ level, restStyle }).settings.flatSpeedKmh);
  return r.ok ? inputNum(r.value) : "";
}

/** Question 3 starts on "Atur sendiri" when a speed was stored (also prefs saved before speed moved to question 3). */
export const storedSpeedManual = (applied: BeginnerInput | null): boolean =>
  applied?.flatSpeedKmh !== undefined || applied?.climbSpeedKmh !== undefined;

/**
 * Initial sleep choice (question 4) from a stored preset: a chip when only a chip value is stored, else Atur sendiri.
 * A stored stop rate does not open it: Istirahat total is its own, always-visible field.
 */
export function storedChoice(applied: BeginnerInput | null): SleepChoice {
  const r = applied?.restStyle ?? "tidur-malam";
  if (!applied) return defaultChoice(r);
  if (applied.sleepHours === undefined) return defaultChoice(r);
  if (applied.sleepHours === SLEEP_HOURS_NONE) return "none"; // stored 0 → the Tanpa tidur chip, not Atur sendiri
  return SLEEP_HOUR_OPTIONS.find((o) => o === applied.sleepHours) ?? "manual";
}

/**
 * Fields the beginner preset must NOT touch: the route plan (checkpoints, planned sleeps, start, event
 * zone, cutoff margin) and bike/luggage mass, which the preset only fills with defaults.
 */
const KEPT_KEYS = ["checkpoints", "plannedSleeps", "startLocal", "timeZone", "cutoffMarginMin", "bikeGearMassKg", "luggageKg"] as const;

function keepUserFields(base: PlannerSettings, current: PlannerSettings): PlannerSettings {
  const next: PlannerSettings = { ...base };
  for (const k of KEPT_KEYS) Object.assign(next, { [k]: current[k] });
  return next;
}

/** Same values for every planner key (key order differs between merged and parsed objects). */
function sameSettings(a: PlannerSettings, b: PlannerSettings): boolean {
  return (Object.keys(a) as (keyof PlannerSettings)[]).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** Settings after applying a preset on top of the current ones (route plan kept). Throws ZodError on invalid input. */
export function applyPreset(current: PlannerSettings, input: BeginnerInput): { settings: PlannerSettings; preset: PresetResult } {
  const preset = beginnerPreset({ ...input, massKg: input.massKg ?? current.riderMassKg });
  return { settings: PlannerSettingsSchema.parse(keepUserFields(preset.settings, current)), preset };
}

/** True when the current settings are exactly what `input` produces (nothing edited afterwards). */
export function matchesPreset(current: PlannerSettings, input: BeginnerInput | null): boolean {
  if (!input) return false;
  try {
    return sameSettings(applyPreset(current, input).settings, current);
  } catch {
    return false;
  }
}

/** True when rider/stop settings differ from both the defaults and the last applied preset. */
export function hasCustomSettings(current: PlannerSettings, applied: BeginnerInput | null): boolean {
  const defaults = keepUserFields({ ...DEFAULT_PLANNER_SETTINGS, riderMassKg: current.riderMassKg }, current);
  return !sameSettings(defaults, current) && !matchesPreset(current, applied);
}

export function massProblem(massKg: number | undefined): string | null {
  if (massKg === undefined) return null; // optional: empty = keep the saved rider mass
  if (!Number.isFinite(massKg)) return "Berat badan harus berupa angka.";
  return MassSchema.safeParse(massKg).success ? null : "Berat badan di luar rentang yang didukung. Cek lagi angkanya, atau kosongkan saja.";
}

export function flatProblem(v: number | undefined): string | null {
  if (v === undefined) return null; // empty = preset speed
  if (!Number.isFinite(v)) return "Speed datar harus berupa angka.";
  return FlatSpeedSchema.safeParse(v).success
    ? null
    : `Speed datar harus antara ${fmtNum(FlatSpeedSchema.minValue ?? 0)} dan ${fmtNum(FlatSpeedSchema.maxValue ?? 0)} km/j.`;
}

/**
 * Climb speed check. With live engine bounds (same helper the engine validates with), anything outside them,
 * including values outside the 3–30 schema, gets one message naming the bounds. Without bounds: engine schema.
 */
export function climbProblem(v: number | undefined, bounds: { minKmh: number; maxKmh: number } | null): string | null {
  if (v === undefined) return null; // empty = estimate from the preset
  if (!Number.isFinite(v)) return "Speed tanjakan harus berupa angka.";
  if (bounds && (v < bounds.minKmh || v > bounds.maxKmh)) {
    return `Di luar rentang masuk akal (${fmtNum(bounds.minKmh)}–${fmtNum(bounds.maxKmh)} km/j).`;
  }
  return ClimbSpeedKmhSchema.safeParse(v).success
    ? null
    : `Speed tanjakan harus antara ${fmtNum(CLIMB_SPEED_KMH_MIN)} dan ${fmtNum(CLIMB_SPEED_KMH_MAX)} km/j.`;
}

export function sleepProblem(v: number | undefined): string | null {
  if (v === undefined) return null; // empty = preset sleep
  if (!Number.isFinite(v)) return "Lama tidur harus berupa angka.";
  return SleepHoursSchema.safeParse(v).success
    ? null
    : `Tidur harus ${fmtNum(SLEEP_HOURS_NONE)} (tanpa tidur) atau ${fmtNum(SLEEP_HOURS_MIN_POSITIVE)}–${fmtNum(SLEEP_HOURS_MAX)} jam, kelipatan ${fmtNum(SLEEP_HOURS_STEP)}.`;
}

/** What the panel hands to App for the live preview: the preset applied to the current settings, plus its confidence. */
export interface BeginnerPreview {
  settings: PlannerSettings;
  confidence: PresetMeta["confidence"];
}

/** applyPreset that reports the engine's ZodError (field + Indonesian message) instead of throwing. */
export function tryApply(
  value: PlannerSettings,
  input: BeginnerInput,
): { ok: true; settings: PlannerSettings; preset: PresetResult } | { ok: false; field: string; message: string } {
  try {
    const r = applyPreset(value, input);
    return { ok: true, settings: r.settings, preset: r.preset };
  } catch (e) {
    const z = zodMessage(e);
    if (!z) throw e;
    return { ok: false, ...z };
  }
}
