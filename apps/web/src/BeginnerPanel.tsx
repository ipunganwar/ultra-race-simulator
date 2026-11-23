import { useEffect, useId, useMemo, useState } from "react";
import {
  CLIMB_REF_GRADE_PCT,
  CLIMB_SPEED_KMH_MAX,
  CLIMB_SPEED_KMH_MIN,
  ClimbSpeedKmhSchema,
  DEFAULT_PLANNER_SETTINGS,
  PRESET_LEVELS,
  PlannerSettingsSchema,
  REST_STYLES,
  SLEEP_HOURS_MAX,
  SLEEP_HOURS_MIN,
  SLEEP_HOURS_STEP,
  SLEEP_HOUR_OPTIONS,
  SleepHoursSchema,
  beginnerPreset,
  climbSpeedBounds,
  climbSpeedFromSettings,
  stopRateFromTotalHours,
  totalHoursFromStopRate,
  type BeginnerInput,
  type PlannerSettings,
  type PresetLevel,
  type PresetMeta,
  type PresetResult,
  type RestStyle,
} from "@urs/engine";
import { ConfidenceBadge, ROUGH_HINT, isRough } from "./ConfidenceBadge";
import { tryEngine, usableRouteKm, zodMessage } from "./engineResult";

const LEVEL_LABELS: Record<PresetLevel, { title: string; hint: string }> = {
  santai: { title: "Santai", hint: "lebih pelan, banyak menikmati jalan" },
  sedang: { title: "Sedang", hint: "ritme touring biasa" },
  kencang: { title: "Kencang", hint: "lebih cepat, kejar waktu" },
};
const REST_LABELS: Record<RestStyle, { title: string; hint: string }> = {
  "tidur-malam": { title: "Tidur malam", hint: "berhenti tidur waktu malam" },
  "gas-terus": { title: "Gas terus", hint: "tidur hanya kalau sudah melek sangat lama" },
  "sering-berhenti": { title: "Berhenti sering", hint: "banyak istirahat pendek" },
};

/** Level × rest-style combos the engine marks as calibrated (asked from the engine, never hard-coded). */
const CALIBRATED_COMBOS: string = PRESET_LEVELS.flatMap((level) =>
  REST_STYLES.filter((restStyle) => beginnerPreset({ level, restStyle }).meta.confidence === "dikalibrasi").map(
    (restStyle) => `${LEVEL_LABELS[level].title} + ${REST_LABELS[restStyle].title}`,
  ),
).join(", ");

type SleepChip = (typeof SLEEP_HOUR_OPTIONS)[number];
/**
 * Gas terus has no "Sampai pagi": its default is the engine's own fixed sleep (the preset without sleepHours),
 * snapped to the nearest chip (180 min → 3 jam). Sent explicitly as sleepHours so the chip the rider sees is
 * exactly what the engine gets and what is stored.
 */
const PUSH_ON_DEFAULT: SleepChip = (() => {
  const h = beginnerPreset({ level: "sedang", restStyle: "gas-terus" }).settings.sleepDurationMin / 60;
  return SLEEP_HOUR_OPTIONS.reduce<SleepChip>((best, o) => (Math.abs(o - h) < Math.abs(best - h) ? o : best), SLEEP_HOUR_OPTIONS[0]);
})();
/** Sleep sub-choice: "pagi" = no sleepHours (engine's clock sleep until morning), a chip value, or "manual" (Atur sendiri). */
type SleepChoice = "pagi" | "manual" | SleepChip;
const defaultChoice = (r: RestStyle): SleepChoice => (r === "gas-terus" ? PUSH_ON_DEFAULT : "pagi");
/** Sleeps this short or shorter get the "siapin cadangan waktu" hint (agreed threshold, in hours). */
const SHORT_SLEEP_MAX_H = 3;

/** Engine schemas with the `.default()` unwrapped, so an empty field can never silently become a number. */
const MassSchema = PlannerSettingsSchema.shape.riderMassKg.unwrap();
const FlatSpeedSchema = PlannerSettingsSchema.shape.flatSpeedKmh.unwrap();
const StopRateSchema = PlannerSettingsSchema.shape.stopMinPer100Km.unwrap();

const fmtNum = (n: number): string => n.toLocaleString("id-ID");
const fmtHours = (h: number): string => `${fmtNum(h)} jam`;
/** Value for a native number input (always "." decimal), rounded to 0.1. */
const inputNum = (n: number): string => String(Math.round(n * 10) / 10);

/** Text field → number; empty (or whitespace) is `undefined`, never `Number("") === 0`. */
export const parseField = (raw: string): number | undefined => (raw.trim() === "" ? undefined : Number(raw));

/**
 * Atur sendiri sleep prefill: the chip the rider had, else the engine's own sleep for this preset when it is a
 * fixed duration (clockWake "" → sleepDurationMin), snapped to SLEEP_HOURS_STEP and clamped to MIN..MAX.
 * "Sampai pagi" (tidur-malam / sering-berhenti) wakes at clockWake, so its length varies per night and
 * sleepDurationMin is only the no-start-time fallback: no honest single number → leave it empty (= preset).
 */
function prefillSleep(choice: SleepChoice, level: PresetLevel, restStyle: RestStyle): string {
  if (typeof choice === "number") return String(choice);
  const r = tryEngine(() => beginnerPreset({ level, restStyle }).settings);
  if (!r.ok) return "";
  const s = r.value;
  if (s.sleepMode !== "clock" || s.clockWake !== "") return "";
  const snapped = Math.round(s.sleepDurationMin / 60 / SLEEP_HOURS_STEP) * SLEEP_HOURS_STEP;
  return String(Math.min(SLEEP_HOURS_MAX, Math.max(SLEEP_HOURS_MIN, snapped)));
}

/**
 * Flat speed the engine gives a level (question 3 prefill for "Atur sendiri"). Level only scales the default flat
 * speed and the stop rate; the flat speed does not depend on rest style or mass. "" when the engine refuses.
 */
function presetFlat(level: PresetLevel, restStyle: RestStyle): string {
  const r = tryEngine(() => beginnerPreset({ level, restStyle }).settings.flatSpeedKmh);
  return r.ok ? inputNum(r.value) : "";
}

/** Question 3 starts on "Atur sendiri" when a speed was stored (also prefs saved before speed moved to question 3). */
const storedSpeedManual = (applied: BeginnerInput | null): boolean => applied?.flatSpeedKmh !== undefined || applied?.climbSpeedKmh !== undefined;

/**
 * Initial sleep choice (question 4) from a stored preset: a chip when only a chip value is stored, else Atur sendiri.
 * A stored stop rate does not open it: Istirahat total is its own, always-visible field.
 */
function storedChoice(applied: BeginnerInput | null): SleepChoice {
  const r = applied?.restStyle ?? "tidur-malam";
  if (!applied) return defaultChoice(r);
  if (applied.sleepHours === undefined) return defaultChoice(r);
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
function hasCustomSettings(current: PlannerSettings, applied: BeginnerInput | null): boolean {
  const defaults = keepUserFields({ ...DEFAULT_PLANNER_SETTINGS, riderMassKg: current.riderMassKg }, current);
  return !sameSettings(defaults, current) && !matchesPreset(current, applied);
}

function massProblem(massKg: number | undefined): string | null {
  if (massKg === undefined) return null; // optional: empty = keep the saved rider mass
  if (!Number.isFinite(massKg)) return "Berat badan harus berupa angka.";
  return MassSchema.safeParse(massKg).success ? null : "Berat badan di luar rentang yang didukung. Cek lagi angkanya, atau kosongkan saja.";
}
function flatProblem(v: number | undefined): string | null {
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
function climbProblem(v: number | undefined, bounds: { minKmh: number; maxKmh: number } | null): string | null {
  if (v === undefined) return null; // empty = estimate from the preset
  if (!Number.isFinite(v)) return "Speed tanjakan harus berupa angka.";
  if (bounds && (v < bounds.minKmh || v > bounds.maxKmh)) {
    return `Di luar rentang masuk akal (${fmtNum(bounds.minKmh)}–${fmtNum(bounds.maxKmh)} km/j).`;
  }
  return ClimbSpeedKmhSchema.safeParse(v).success ? null : `Speed tanjakan harus antara ${fmtNum(CLIMB_SPEED_KMH_MIN)} dan ${fmtNum(CLIMB_SPEED_KMH_MAX)} km/j.`;
}
function sleepProblem(v: number | undefined): string | null {
  if (v === undefined) return null; // empty = preset sleep
  if (!Number.isFinite(v)) return "Lama tidur harus berupa angka.";
  return SleepHoursSchema.safeParse(v).success
    ? null
    : `Tidur harus antara ${fmtHours(SLEEP_HOURS_MIN)} dan ${fmtHours(SLEEP_HOURS_MAX)}, kelipatan ${fmtHours(SLEEP_HOURS_STEP)}.`;
}

/** What the panel hands to App for the live preview: the preset applied to the current settings, plus its confidence. */
export interface BeginnerPreview {
  settings: PlannerSettings;
  confidence: PresetMeta["confidence"];
}

interface Props {
  value: PlannerSettings;
  /** Called only with values that pass the zod schema (the shared settings: start time and "Pakai ke pengaturan"). */
  onValidChange: (s: PlannerSettings) => void;
  /** Label of the open route, or null when none is open. */
  routeName: string | null;
  /** Last applied beginner choice (persisted), or null. */
  applied: BeginnerInput | null;
  onApplied: (input: BeginnerInput) => void;
  /** Live preview for the result section; null = inputs invalid (App keeps the last valid preview, marked stale). */
  onPreview: (p: BeginnerPreview | null) => void;
  /** Route distance (km) and ascent (m) from the last simulation, or null without a route. */
  routeKm: number | null;
  routeAscentM: number | null;
  /** Perkiraan-scenario sleep count of the current preview, or null when unknown / out of date. */
  previewSleepCount: number | null;
}

type Field = "flat" | "climb" | "rest" | "sleep";
type ApplyField = Field | "mass";
const APPLY_FIELD_NAMES: Record<ApplyField, string> = {
  sleep: "tidur per malam",
  rest: "istirahat total",
  flat: "speed datar",
  climb: "speed tanjakan",
  mass: "berat badan",
};
const NO_TOUCH: Record<Field, boolean> = { flat: false, climb: false, rest: false, sleep: false };

export function BeginnerPanel({ value, onValidChange, routeName, applied, onApplied, onPreview, routeKm, routeAscentM, previewSleepCount }: Props) {
  const ids = useId();
  const [level, setLevel] = useState<PresetLevel>(applied?.level ?? "sedang");
  const [restStyle, setRestStyle] = useState<RestStyle>(applied?.restStyle ?? "tidur-malam");
  const [choice, setChoice] = useState<SleepChoice>(() => storedChoice(applied));
  const [mass, setMass] = useState<string>(applied?.massKg === undefined ? "" : String(applied.massKg));
  // Question 3 "Atur sendiri": the speed fields replace the level; the input then uses level "sedang" (neutral stop scale).
  const [speedManual, setSpeedManual] = useState<boolean>(() => storedSpeedManual(applied));
  // Flat speed: the stored one, else (old prefs with only a climb speed) the stored level's flat speed, so the speed
  // the rider had is what gets sent with level "sedang".
  const [flatRaw, setFlatRaw] = useState<string>(() =>
    applied?.flatSpeedKmh !== undefined ? String(applied.flatSpeedKmh) : applied && storedSpeedManual(applied) ? presetFlat(applied.level, applied.restStyle) : "",
  );
  // Climb: shows the engine estimate until the rider edits it; only an edited value is sent as climbSpeedKmh.
  // Typed flat speed is remembered across level switches; only a never-edited field is prefilled from the last level.
  // A stored flat speed counts as the rider's own (it was sent and applied). Nothing new is persisted for this.
  const [flatDirty, setFlatDirty] = useState<boolean>(applied?.flatSpeedKmh !== undefined);
  const [climbRaw, setClimbRaw] = useState<string>(applied?.climbSpeedKmh === undefined ? "" : String(applied.climbSpeedKmh));
  const [climbDirty, setClimbDirty] = useState<boolean>(applied?.climbSpeedKmh !== undefined);
  // Istirahat total: null = not edited (shows the current rate as hours for this route); prefs keep the rate.
  const [restRaw, setRestRaw] = useState<string | null>(null);
  const restoredRate = applied?.stopMinPer100Km;
  const [sleepRaw, setSleepRaw] = useState<string>(applied?.sleepHours === undefined ? "" : String(applied.sleepHours));
  const [touched, setTouched] = useState<Record<Field, boolean>>(NO_TOUCH);
  const [status, setStatus] = useState<string | null>(null);
  const [applyTried, setApplyTried] = useState(false);
  const touch = (f: Field): void => setTouched((t) => (t[f] ? t : { ...t, [f]: true }));

  const manual = choice === "manual"; // question 4 Atur sendiri: sleep + Istirahat total
  const sentLevel: PresetLevel = speedManual ? "sedang" : level;
  const massKg = parseField(mass);
  const massError = massProblem(massKg);
  const riderMass = massError ? value.riderMassKg : (massKg ?? value.riderMassKg);

  // ---- Atur sendiri values (each optional; empty = preset). Validated with engine schemas BEFORE any engine call.
  const flatValue = speedManual ? parseField(flatRaw) : undefined;
  const flatErr = speedManual ? flatProblem(flatValue) : null;
  const sleepValue = manual ? parseField(sleepRaw) : undefined;
  const sleepErr = manual ? sleepProblem(sleepValue) : null;
  const sleepHours: number | undefined = manual ? (sleepErr ? undefined : sleepValue) : choice === "pagi" ? undefined : choice;

  // Per-route conversions only with a usable distance (> 0 km); a 0 km route (e.g. two identical GPX points) would throw.
  const restKm = usableRouteKm(routeKm);
  const restDisabledReason =
    routeKm === null ? "Buka rute dulu: jam istirahat dihitung dari jarak rute." : restKm === null ? "Jarak rute 0 km, istirahat total nggak bisa dihitung." : null;
  let restErr: string | null = null;
  // Istirahat total is always visible (not tied to the sleep chip): the stored rate is restored, an edit replaces it.
  let restRate: number | undefined = restoredRate;
  if (restRaw !== null) {
    const hours = parseField(restRaw);
    if (hours === undefined) restRate = undefined;
    else if (restKm !== null) {
      const r = tryEngine(() => stopRateFromTotalHours(hours, restKm));
      if (r.ok) restRate = r.value;
      else restErr = r.message;
    }
  }

  // Base input without the climb speed: drives the climb estimate and its bounds.
  const baseInput: BeginnerInput = {
    level: sentLevel,
    restStyle,
    massKg: riderMass,
    ...(flatValue === undefined || flatErr ? {} : { flatSpeedKmh: flatValue }),
    ...(sleepHours === undefined ? {} : { sleepHours }),
    ...(restRate === undefined || restErr ? {} : { stopMinPer100Km: restRate }),
  };
  const baseOk = !massError && !flatErr && !sleepErr && !restErr;
  const base = baseOk ? tryEngine(() => beginnerPreset(baseInput)) : null;
  const baseSettings = base?.ok ? base.value.settings : null;
  const bounds = speedManual && baseOk ? tryEngine(() => climbSpeedBounds(baseInput)) : null;
  const climbDisabledReason = bounds && !bounds.ok ? bounds.message : null;
  const climbEstimate = baseSettings ? tryEngine(() => climbSpeedFromSettings(baseSettings)) : null;
  const climbShown = climbDirty ? climbRaw : climbEstimate?.ok ? inputNum(climbEstimate.value) : "";
  const climbValue = speedManual && climbDirty && !climbDisabledReason ? parseField(climbRaw) : undefined;
  let climbErr = speedManual && climbDirty && !climbDisabledReason ? climbProblem(climbValue, bounds?.ok ? bounds.value : null) : null;

  const restNow = restKm !== null && baseSettings ? tryEngine(() => totalHoursFromStopRate(baseSettings.stopMinPer100Km, restKm)) : null;
  const restShown = restKm === null ? "" : (restRaw ?? (restNow?.ok ? inputNum(restNow.value) : ""));
  const restMaxRun = restKm !== null ? tryEngine(() => totalHoursFromStopRate(StopRateSchema.maxValue ?? 0, restKm)) : null;
  const restMax = restMaxRun?.ok ? Math.floor(restMaxRun.value * 10) / 10 : undefined;

  const input: BeginnerInput = {
    level: sentLevel,
    restStyle,
    ...(massKg === undefined || massError ? {} : { massKg }),
    ...(flatValue === undefined || flatErr ? {} : { flatSpeedKmh: flatValue }),
    ...(climbValue === undefined || climbErr ? {} : { climbSpeedKmh: climbValue }),
    ...(sleepHours === undefined ? {} : { sleepHours }),
    ...(restRate === undefined || restErr ? {} : { stopMinPer100Km: restRate }),
  };

  // Full preview (engine may still reject a valid-looking combination, e.g. climb vs flat speed): catch, never crash.
  const fieldInvalid = Boolean(massError || flatErr || climbErr || sleepErr || restErr);
  const inputKey = JSON.stringify(input);
  const previewRun = useMemo(() => (fieldInvalid ? null : tryApply(value, input)), [fieldInvalid, inputKey, value]);
  let generalErr: string | null = null;
  if (previewRun && !previewRun.ok) {
    if (previewRun.field === "climbSpeedKmh" && speedManual && climbDirty) climbErr = previewRun.message;
    else generalErr = previewRun.message;
  }
  const preview = previewRun?.ok ? previewRun.preset : null;

  useEffect(() => {
    onPreview(previewRun?.ok ? { settings: previewRun.settings, confidence: previewRun.preset.meta.confidence } : null);
  }, [previewRun, onPreview]);

  const shown = {
    flat: touched.flat ? flatErr : null,
    climb: touched.climb ? climbErr : null,
    rest: touched.rest ? restErr : null,
    sleep: touched.sleep ? sleepErr : null,
  };
  // First invalid field in page order (q3 speed datar, speed tanjakan; q4 tidur, istirahat; berat badan): named and focused.
  const problems: [ApplyField, string | null][] = [
    ["flat", flatErr],
    ["climb", climbErr],
    ["sleep", sleepErr],
    ["rest", restErr],
    ["mass", massError],
  ];
  const firstInvalid = problems.find(([, err]) => err !== null)?.[0] ?? null;
  const applyBlocked = firstInvalid !== null || generalErr !== null || !previewRun?.ok;
  // Shown only after a click while invalid; clears itself once everything is valid again.
  const applyReason = !applyTried || !applyBlocked
    ? null
    : firstInvalid
      ? `Perbaiki ${APPLY_FIELD_NAMES[firstInvalid]} dulu.`
      : generalErr
        ? `Pilihan ini belum bisa dihitung: ${generalErr}`
        : "Perbaiki isian dulu.";
  const shortSleep = sleepHours !== undefined && sleepHours <= SHORT_SLEEP_MAX_H;

  function onRestStyle(r: RestStyle): void {
    setRestStyle(r);
    // "Sampai pagi" does not exist for gas-terus → fall back to that style's default.
    if (choice === "pagi" && defaultChoice(r) !== "pagi") setChoice(defaultChoice(r));
  }

  function onChoice(c: SleepChoice): void {
    if (c === "manual" && choice !== "manual") {
      if (sleepRaw.trim() === "") setSleepRaw(prefillSleep(choice, sentLevel, restStyle));
      setTouched((t) => ({ ...t, sleep: false }));
    }
    setChoice(c);
  }

  /**
   * Question 3. Picking "Atur sendiri" keeps typed speeds; a never-edited flat field is prefilled from the last picked
   * level. Whatever the flat field holds is sent (the input switches to level "sedang", so an unsent prefill would
   * silently drop to Sedang speed). The climb field keeps its own state: an edited value comes back and is sent;
   * otherwise it shows the engine estimate for the sent input (same flat speed and mass → the level's number).
   */
  function onSpeed(c: PresetLevel | "manual"): void {
    if (c !== "manual") {
      setLevel(c);
      setSpeedManual(false);
      return;
    }
    if (speedManual) return;
    if (!flatDirty) setFlatRaw(presetFlat(level, restStyle));
    setTouched((t) => ({ ...t, flat: false, climb: false }));
    setSpeedManual(true);
  }

  function onStart(startLocal: string): void {
    const r = PlannerSettingsSchema.safeParse({ ...value, startLocal });
    if (r.success) onValidChange(r.data);
  }

  function onApply(): void {
    if (applyBlocked || !previewRun?.ok) {
      // Nothing is applied: reveal the field messages, show one reason below the button, focus the first invalid field.
      setTouched({ flat: true, climb: true, rest: true, sleep: true });
      setApplyTried(true);
      if (firstInvalid) document.getElementById(`${ids}-${firstInvalid}`)?.focus();
      return;
    }
    setApplyTried(false);
    if (hasCustomSettings(value, applied) && !window.confirm("Pengaturan rider dan tidur yang sudah kamu ubah akan diganti preset ini. Checkpoint, waktu start, dan time zone tetap. Lanjut?")) return;
    onValidChange(previewRun.settings);
    onApplied(input);
    const extra = [
      input.flatSpeedKmh === undefined ? "" : `speed datar ${fmtNum(input.flatSpeedKmh)} km/j`,
      input.climbSpeedKmh === undefined ? "" : `tanjakan ${fmtNum(input.climbSpeedKmh)} km/j`,
      input.stopMinPer100Km === undefined ? "" : `stop ${fmtNum(input.stopMinPer100Km)} mnt/100 km`,
    ].filter(Boolean);
    setStatus(
      `Preset dipakai: ${speedManual ? "speed atur sendiri" : LEVEL_LABELS[level].title}, ${REST_LABELS[restStyle].title}, tidur ${sleepHours === undefined ? "sampai pagi" : fmtHours(sleepHours)}${extra.length ? `, ${extra.join(", ")}` : ""}.`,
    );
  }

  const describedBy = (...idsList: (string | false | null)[]): string | undefined => idsList.filter(Boolean).join(" ") || undefined;
  const sleepCountHint = manual && previewSleepCount !== null && previewSleepCount > 0 ? `sekitar ${fmtNum(previewSleepCount)} kali tidur di rute ini` : null;

  return (
    <section className="settings beginner" aria-labelledby={`${ids}-title`} data-testid="beginner-panel">
      <h2 id={`${ids}-title`}>Mode Pemula</h2>

      <div className="q">
        <p className="q-title">1. Rute</p>
        {routeName ? (
          <>
            <p data-testid="beginner-route">
              {routeName}{" "}
              <label className="button" htmlFor="route-file">
                Ganti rute
              </label>
            </p>
            {routeKm !== null && (
              <p className="route-facts" data-testid="beginner-route-facts">
                {fmtNum(Math.round(routeKm * 10) / 10)} km · tanjakan {fmtNum(Math.round(routeAscentM ?? 0))} m
              </p>
            )}
          </>
        ) : (
          <label className="button" htmlFor="route-file">
            Pilih file rute (GPX/FIT)
          </label>
        )}
      </div>

      <div className="q">
        <label htmlFor="startLocal" className="q-title">
          2. Kapan start? <small className="hint">(jam lokal event)</small>
        </label>
        <input type="datetime-local" id="startLocal" name="startLocal" value={value.startLocal} onChange={(e) => onStart(e.target.value)} />
      </div>

      <fieldset className="q" data-testid="beginner-level">
        <legend className="q-title">3. Seberapa kencang kamu biasanya gowes?</legend>
        <div className="choices">
          {PRESET_LEVELS.map((l) => (
            <label key={l} className="choice">
              <input type="radio" name={`${ids}-level`} value={l} checked={!speedManual && level === l} onChange={() => onSpeed(l)} />
              <span className="choice-text">
                {LEVEL_LABELS[l].title}
                <small className="hint choice-hint">{LEVEL_LABELS[l].hint}</small>
              </span>
            </label>
          ))}
          {/* Fourth option of the same radio group (arrow keys move through all four), same row style as the levels. */}
          <label className="choice">
            <input type="radio" name={`${ids}-level`} value="manual" checked={speedManual} onChange={() => onSpeed("manual")} />
            <span className="choice-text">
              Atur sendiri
              <small className="hint choice-hint">isi speed datar dan tanjakan sendiri</small>
            </span>
          </label>
        </div>
        {speedManual && (
          <div className="sub-item speed-manual" data-testid="beginner-speed">
            <p className="hint" data-testid="beginner-speed-level-hint">
              Lama stop ikut skala Sedang, kecuali Istirahat total diisi.
            </p>
            <div className="manual-field">
              <label htmlFor={`${ids}-flat`}>Speed datar saat masih segar (km/j)</label>
              <input
                id={`${ids}-flat`}
                name="beginnerFlatSpeedKmh"
                type="number"
                inputMode="decimal"
                min={FlatSpeedSchema.minValue ?? undefined}
                max={FlatSpeedSchema.maxValue ?? undefined}
                step="any"
                placeholder={baseSettings && flatValue === undefined ? inputNum(baseSettings.flatSpeedKmh) : undefined}
                value={flatRaw}
                onChange={(e) => {
                  setFlatRaw(e.target.value);
                  setFlatDirty(true);
                  touch("flat");
                }}
                onBlur={() => touch("flat")}
                aria-invalid={Boolean(shown.flat)}
                aria-describedby={describedBy(`${ids}-flat-hint`, shown.flat && `${ids}-flat-err`)}
              />
              <small id={`${ids}-flat-hint`} className="hint">
                Isi speed kamu di jalan datar waktu badan masih segar, misalnya di jam pertama. Jangan pakai rata-rata satu ride dari Strava, karena capeknya udah dihitung otomatis.
              </small>
              {shown.flat && (
                <small id={`${ids}-flat-err`} className="err" data-testid="beginner-flat-error">
                  {shown.flat}
                </small>
              )}
            </div>
            <div className="manual-field">
              <label htmlFor={`${ids}-climb`}>Speed di tanjakan (km/j)</label>
              <input
                id={`${ids}-climb`}
                name="beginnerClimbSpeedKmh"
                type="number"
                inputMode="decimal"
                min={bounds?.ok ? bounds.value.minKmh : undefined}
                max={bounds?.ok ? bounds.value.maxKmh : undefined}
                step={0.1}
                value={climbDisabledReason ? "" : climbShown}
                disabled={Boolean(climbDisabledReason)}
                onChange={(e) => {
                  setClimbRaw(e.target.value);
                  setClimbDirty(true);
                  touch("climb");
                }}
                onBlur={() => touch("climb")}
                aria-invalid={Boolean(shown.climb)}
                aria-describedby={describedBy(`${ids}-climb-hint`, shown.climb && `${ids}-climb-err`)}
                data-dirty={climbDirty ? "true" : "false"}
              />
              <small id={`${ids}-climb-hint`} className={climbDisabledReason ? "err" : "hint"} data-testid="beginner-climb-hint">
                {climbDisabledReason ?? (
                  <>
                    Speed di tanjakan sekitar {fmtNum(CLIMB_REF_GRADE_PCT)}%. Angka awalnya estimasi, ganti kalau kamu tau angka sendiri.
                    {bounds?.ok && " "}
                    {bounds?.ok && (
                      <span data-testid="beginner-climb-bounds">
                        Masuk akal: {fmtNum(bounds.value.minKmh)}–{fmtNum(bounds.value.maxKmh)} km/j untuk setting kamu.
                      </span>
                    )}
                  </>
                )}
              </small>
              {shown.climb && (
                <small id={`${ids}-climb-err`} className="err" data-testid="beginner-climb-error">
                  {shown.climb}
                </small>
              )}
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="q">
        <legend className="q-title">4. Gaya istirahat</legend>
        <div className="choices">
          {REST_STYLES.map((r) => (
            <label key={r} className="choice">
              <input type="radio" name={`${ids}-rest`} value={r} checked={restStyle === r} onChange={() => onRestStyle(r)} />
              <span className="choice-text">
                {REST_LABELS[r].title}
                <small className="hint choice-hint">{REST_LABELS[r].hint}</small>
              </span>
            </label>
          ))}
        </div>
        <fieldset
          className="sub-choice"
          aria-describedby={shortSleep && !manual ? `${ids}-short-sleep` : undefined}
          data-testid="beginner-sleep"
        >
          <legend>{restStyle === "gas-terus" ? "Sekali tidur berapa jam?" : "Tidur berapa jam tiap malam?"}</legend>
          <div className="chip-radios">
            {restStyle !== "gas-terus" && (
              <label className="chip-radio">
                <input type="radio" name={`${ids}-sleep-choice`} checked={choice === "pagi"} onChange={() => onChoice("pagi")} />
                Sampai pagi
              </label>
            )}
            {SLEEP_HOUR_OPTIONS.map((h) => (
              <label key={h} className="chip-radio">
                <input type="radio" name={`${ids}-sleep-choice`} checked={choice === h} onChange={() => onChoice(h)} />
                {fmtHours(h)}
              </label>
            ))}
            <label className="chip-radio">
              <input type="radio" name={`${ids}-sleep-choice`} checked={manual} onChange={() => onChoice("manual")} />
              Atur sendiri (opsional)
            </label>
          </div>
          {manual && (
            <div className="manual-field" data-testid="beginner-manual">
              <label htmlFor={`${ids}-sleep`}>Tidur per malam (jam)</label>
              <input
                id={`${ids}-sleep`}
                name="beginnerSleepHours"
                type="number"
                inputMode="decimal"
                min={SLEEP_HOURS_MIN}
                max={SLEEP_HOURS_MAX}
                step={SLEEP_HOURS_STEP}
                value={sleepRaw}
                onChange={(e) => {
                  setSleepRaw(e.target.value);
                  touch("sleep");
                }}
                onBlur={() => touch("sleep")}
                aria-invalid={Boolean(shown.sleep)}
                aria-describedby={describedBy(`${ids}-sleep-hint`, shown.sleep && `${ids}-sleep-err`, shortSleep && `${ids}-short-sleep`)}
              />
              <small id={`${ids}-sleep-hint`} className="hint" data-testid="beginner-sleep-hint">
                Kosong = ikut preset.
                {sleepCountHint && (
                  <>
                    {" "}
                    <span data-testid="beginner-sleep-count">{sleepCountHint}.</span>
                  </>
                )}
              </small>
              {shown.sleep && (
                <small id={`${ids}-sleep-err`} className="err" data-testid="beginner-sleep-error">
                  {shown.sleep}
                </small>
              )}
            </div>
          )}
          {shortSleep && (
            <small id={`${ids}-short-sleep`} className="hint short-sleep" data-testid="beginner-short-sleep">
              Tidur pendek bikin perkiraan cenderung terlalu cepat, siapin cadangan waktu.
            </small>
          )}
        </fieldset>

        {/* Always visible, optional, separate from the sleep chips. */}
        <div className="sub-item manual-field" data-testid="beginner-rest-total">
          <label htmlFor={`${ids}-rest`}>Istirahat total (jam)</label>
          <input
            id={`${ids}-rest`}
            name="beginnerRestTotalHours"
            type="number"
            inputMode="decimal"
            min={0}
            max={restMax}
            step="any"
            value={restShown}
            disabled={restDisabledReason !== null}
            onChange={(e) => {
              setRestRaw(e.target.value);
              touch("rest");
            }}
            onBlur={() => touch("rest")}
            aria-invalid={Boolean(shown.rest)}
            aria-describedby={describedBy(`${ids}-rest-hint`, restDisabledReason === null && `${ids}-rest-route`, shown.rest && `${ids}-rest-err`)}
          />
          <small id={`${ids}-rest-hint`} className="hint" data-testid="beginner-rest-hint">
            {restDisabledReason ?? "Opsional. Total semua stop pendek di rute ini, di luar tidur. Kosong = ikut preset."}
          </small>
          {restDisabledReason === null && (
            <small id={`${ids}-rest-route`} className="hint" data-testid="beginner-rest-route">
              Dihitung ulang dari jarak rute ini.
            </small>
          )}
          {shown.rest && (
            <small id={`${ids}-rest-err`} className="err" data-testid="beginner-rest-error">
              {shown.rest}
            </small>
          )}
        </div>
      </fieldset>

      <div className="q">
        <label htmlFor={`${ids}-mass`} className="q-title">
          Berat badan (kg) <small className="hint">· opsional, kosong = pakai yang tersimpan ({value.riderMassKg} kg)</small>
        </label>
        <input
          id={`${ids}-mass`}
          name="beginnerMassKg"
          type="number"
          inputMode="decimal"
          step={0.5}
          value={mass}
          onChange={(e) => setMass(e.target.value)}
          aria-invalid={Boolean(massError)}
          aria-describedby={massError ? `${ids}-mass-err` : undefined}
        />
        {massError && (
          <small id={`${ids}-mass-err`} className="err" data-testid="beginner-mass-error">
            {massError}
          </small>
        )}
      </div>

      {preview && (
        <div className="q" data-testid="beginner-preview">
          <p>
            Tingkat keyakinan: <ConfidenceBadge confidence={preview.meta.confidence} hintId={`${ids}-rough`} testId="beginner-confidence" />
          </p>
          {isRough(preview.meta.confidence) && (
            <p id={`${ids}-rough`} className="confidence-hint" data-testid="beginner-rough-hint">
              {ROUGH_HINT}
              {CALIBRATED_COMBOS && ` Kombinasi yang sudah dikalibrasi: ${CALIBRATED_COMBOS}.`}
            </p>
          )}
          {(preview.meta.notes.length > 0 || preview.meta.sources.length > 0) && (
            <details>
              <summary>Dari mana angkanya?</summary>
              <ul>
                {preview.meta.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
                {preview.meta.sources.map((s) => (
                  <li key={s}>Sumber: {s}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      <div className="apply-block">
        {/* aria-disabled (not disabled): stays focusable, and a click explains what to fix instead of doing nothing. */}
        <button
          type="button"
          className="primary"
          onClick={onApply}
          aria-disabled={applyBlocked ? "true" : undefined}
          aria-describedby={applyReason ? `${ids}-apply-why` : undefined}
          data-testid="beginner-apply"
        >
          Pakai ke pengaturan
        </button>
        {applyReason && (
          <p id={`${ids}-apply-why`} className="err apply-why" data-testid="beginner-apply-reason">
            {applyReason}
          </p>
        )}
        <p className="hint" aria-live="polite" data-testid="beginner-status">
          {status}
        </p>
      </div>
      <p className="hint">Hasil di sebelah langsung ikut pilihan kamu. Pengaturan di mode Lengkap baru berubah setelah kamu tekan "Pakai ke pengaturan".</p>
    </section>
  );
}

/** applyPreset that reports the engine's ZodError (field + Indonesian message) instead of throwing. */
function tryApply(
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
