import { useId, useState } from "react";
import { ZodError } from "zod";
import {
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
  type BeginnerInput,
  type PlannerSettings,
  type PresetLevel,
  type PresetResult,
  type RestStyle,
} from "@urs/engine";
import { ConfidenceBadge, ROUGH_HINT, isRough } from "./ConfidenceBadge";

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
const StopRateSchema = PlannerSettingsSchema.shape.stopMinPer100Km.unwrap();
const MassSchema = PlannerSettingsSchema.shape.riderMassKg.unwrap();

const fmtNum = (n: number): string => n.toLocaleString("id-ID");
const fmtHours = (h: number): string => `${fmtNum(h)} jam`;

/** Text field → number; empty (or whitespace) is `undefined`, never `Number("") === 0`. */
export const parseField = (raw: string): number | undefined => (raw.trim() === "" ? undefined : Number(raw));

/**
 * Atur sendiri sleep prefill: the chip the rider had, else the engine's own sleep for this preset when it is a
 * fixed duration (clockWake "" → sleepDurationMin), snapped to SLEEP_HOURS_STEP and clamped to MIN..MAX.
 * "Sampai pagi" (tidur-malam / sering-berhenti) wakes at clockWake, so its length varies per night and
 * sleepDurationMin is only the no-start-time fallback: no honest single number → leave it empty.
 */
function prefillSleep(choice: SleepChoice, level: PresetLevel, restStyle: RestStyle): string {
  if (typeof choice === "number") return String(choice);
  const s = beginnerPreset({ level, restStyle }).settings;
  if (s.sleepMode !== "clock" || s.clockWake !== "") return "";
  const snapped = Math.round(s.sleepDurationMin / 60 / SLEEP_HOURS_STEP) * SLEEP_HOURS_STEP;
  return String(Math.min(SLEEP_HOURS_MAX, Math.max(SLEEP_HOURS_MIN, snapped)));
}

/** Initial sleep choice from a stored preset: a chip when it matches one and there is no manual stop rate, else Atur sendiri. */
function storedChoice(applied: BeginnerInput | null): SleepChoice {
  const r = applied?.restStyle ?? "tidur-malam";
  if (!applied) return defaultChoice(r);
  if (applied.stopMinPer100Km !== undefined) return "manual";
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

/** Settings after applying a preset on top of the current ones. Throws (ZodError) when massKg is out of range. */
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

/** Only called after every field passed its engine schema (safeParse); the catch is a last guard, never the validator. */
function previewPreset(value: PlannerSettings, input: BeginnerInput): PresetResult | null {
  try {
    return applyPreset(value, input).preset;
  } catch (e) {
    if (!(e instanceof ZodError)) throw e;
    return null;
  }
}

function massProblem(massKg: number | undefined): string | null {
  if (massKg === undefined) return null; // optional: empty = keep the saved rider mass
  if (!Number.isFinite(massKg)) return "Berat badan harus berupa angka.";
  return MassSchema.safeParse(massKg).success ? null : "Berat badan di luar rentang yang didukung. Cek lagi angkanya, atau kosongkan saja.";
}
function stopProblem(v: number | undefined): string | null {
  if (v === undefined) return "Isi stop pendek dulu.";
  if (!Number.isFinite(v)) return "Stop pendek harus berupa angka.";
  return StopRateSchema.safeParse(v).success
    ? null
    : `Stop pendek harus antara ${fmtNum(StopRateSchema.minValue ?? 0)} dan ${fmtNum(StopRateSchema.maxValue ?? 0)} menit per 100 km.`;
}
function sleepProblem(v: number | undefined): string | null {
  if (v === undefined) return "Isi lama tidur dulu.";
  if (!Number.isFinite(v)) return "Lama tidur harus berupa angka.";
  return SleepHoursSchema.safeParse(v).success
    ? null
    : `Tidur harus antara ${fmtHours(SLEEP_HOURS_MIN)} dan ${fmtHours(SLEEP_HOURS_MAX)}, kelipatan ${fmtHours(SLEEP_HOURS_STEP)}.`;
}

interface Props {
  value: PlannerSettings;
  /** Called only with values that pass the zod schema. */
  onValidChange: (s: PlannerSettings) => void;
  /** Label of the open route, or null when none is open. */
  routeName: string | null;
  /** Last applied beginner choice (persisted), or null. */
  applied: BeginnerInput | null;
  onApplied: (input: BeginnerInput) => void;
}

export function BeginnerPanel({ value, onValidChange, routeName, applied, onApplied }: Props) {
  const ids = useId();
  const [level, setLevel] = useState<PresetLevel>(applied?.level ?? "sedang");
  const [restStyle, setRestStyle] = useState<RestStyle>(applied?.restStyle ?? "tidur-malam");
  const [choice, setChoice] = useState<SleepChoice>(() => storedChoice(applied));
  const [manualStop, setManualStop] = useState<string>(applied?.stopMinPer100Km === undefined ? "" : String(applied.stopMinPer100Km));
  const [manualSleep, setManualSleep] = useState<string>(applied?.sleepHours === undefined ? "" : String(applied.sleepHours));
  const [mass, setMass] = useState<string>(applied?.massKg === undefined ? "" : String(applied.massKg));
  const [status, setStatus] = useState<string | null>(null);
  // Atur sendiri field messages appear only after the rider touched the field or pressed Apply (not on open).
  const [touched, setTouched] = useState<{ stop: boolean; sleep: boolean }>({ stop: false, sleep: false });

  const massKg = parseField(mass);
  const stopValue = parseField(manualStop);
  const sleepValue = parseField(manualSleep);
  const massError = massProblem(massKg);
  const stopProblemNow = choice === "manual" ? stopProblem(stopValue) : null;
  const sleepProblemNow = choice === "manual" ? sleepProblem(sleepValue) : null;
  const stopError = touched.stop ? stopProblemNow : null;
  const sleepError = touched.sleep ? sleepProblemNow : null;
  const sleepHours: number | undefined = choice === "manual" ? sleepValue : choice === "pagi" ? undefined : choice;
  const input: BeginnerInput = {
    level,
    restStyle,
    ...(massKg === undefined ? {} : { massKg }),
    ...(sleepHours === undefined ? {} : { sleepHours }),
    ...(choice === "manual" && stopValue !== undefined ? { stopMinPer100Km: stopValue } : {}),
  };
  const invalid = Boolean(massError || stopProblemNow || sleepProblemNow);
  // Every field is checked with its engine schema first, so the engine is only called with valid input.
  const preview = invalid ? null : previewPreset(value, input);
  // Disabled once a problem is visible. An untouched empty Atur sendiri field keeps Apply enabled: pressing it
  // reveals the field message and focuses the field instead of applying.
  const blocked = Boolean(massError || stopError || sleepError) || (!invalid && preview === null);
  const applyReason = massError
    ? "Perbaiki berat badan dulu."
    : stopError || sleepError
      ? "Perbaiki isian Atur sendiri dulu."
      : preview === null
        ? "Pilihan ini belum bisa dihitung."
        : null;
  const shortSleep = sleepHours !== undefined && !sleepProblemNow && sleepHours <= SHORT_SLEEP_MAX_H;

  function onRestStyle(r: RestStyle): void {
    setRestStyle(r);
    // "Sampai pagi" does not exist for gas-terus → fall back to that style's default.
    if (choice === "pagi" && defaultChoice(r) !== "pagi") setChoice(defaultChoice(r));
  }

  function onChoice(c: SleepChoice): void {
    if (c === "manual" && choice !== "manual") {
      // Prefill Atur sendiri with what the engine uses now for this level + rest style (never invented numbers).
      if (manualStop.trim() === "") setManualStop(String(beginnerPreset({ level, restStyle }).settings.stopMinPer100Km));
      if (manualSleep.trim() === "") setManualSleep(prefillSleep(choice, level, restStyle));
      setTouched({ stop: false, sleep: false });
    }
    setChoice(c);
  }

  function onStart(startLocal: string): void {
    const r = PlannerSettingsSchema.safeParse({ ...value, startLocal });
    if (r.success) onValidChange(r.data);
  }

  function onApply(): void {
    if (blocked) return;
    if (invalid) {
      // Only untouched Atur sendiri fields are wrong: show their messages and move focus to the first one.
      setTouched({ stop: true, sleep: true });
      document.getElementById(stopProblemNow ? `${ids}-stop` : `${ids}-sleep-h`)?.focus();
      return;
    }
    if (hasCustomSettings(value, applied) && !window.confirm("Pengaturan rider dan tidur yang sudah kamu ubah akan diganti preset ini. Checkpoint, waktu start, dan time zone tetap. Lanjut?")) return;
    const { settings } = applyPreset(value, input);
    onValidChange(settings);
    onApplied(input);
    const stopText = input.stopMinPer100Km === undefined ? "" : `, stop ${fmtNum(input.stopMinPer100Km)} mnt/100 km`;
    setStatus(`Preset dipakai: ${LEVEL_LABELS[level].title}, ${REST_LABELS[restStyle].title}, tidur ${sleepHours === undefined ? "sampai pagi" : fmtHours(sleepHours)}${stopText}.`);
  }

  return (
    <section className="settings beginner" aria-labelledby={`${ids}-title`} data-testid="beginner-panel">
      <h2 id={`${ids}-title`}>Mode pemula: 4 pertanyaan</h2>

      <div className="q">
        <p className="q-title">1. Rute</p>
        {routeName ? (
          <p data-testid="beginner-route">
            {routeName}{" "}
            <label className="button" htmlFor="route-file">
              Ganti rute
            </label>
          </p>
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

      <fieldset className="q">
        <legend className="q-title">3. Seberapa kencang kamu biasanya gowes?</legend>
        <div className="choices">
          {PRESET_LEVELS.map((l) => (
            <label key={l} className="choice">
              <input type="radio" name={`${ids}-level`} value={l} checked={level === l} onChange={() => setLevel(l)} />
              <span className="choice-text">
                {LEVEL_LABELS[l].title}
                <small className="hint choice-hint">{LEVEL_LABELS[l].hint}</small>
              </span>
            </label>
          ))}
        </div>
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
          aria-describedby={shortSleep && choice !== "manual" ? `${ids}-short-sleep` : undefined}
          data-testid="beginner-sleep"
        >
          <legend>{restStyle === "gas-terus" ? "Sekali tidur berapa jam?" : "Tidur berapa jam tiap malam?"}</legend>
          <div className="chip-radios">
            {restStyle !== "gas-terus" && (
              <label className="chip-radio">
                <input type="radio" name={`${ids}-sleep`} checked={choice === "pagi"} onChange={() => onChoice("pagi")} />
                Sampai pagi
              </label>
            )}
            {SLEEP_HOUR_OPTIONS.map((h) => (
              <label key={h} className="chip-radio">
                <input type="radio" name={`${ids}-sleep`} checked={choice === h} onChange={() => onChoice(h)} />
                {fmtHours(h)}
              </label>
            ))}
            <label className="chip-radio">
              <input type="radio" name={`${ids}-sleep`} checked={choice === "manual"} onChange={() => onChoice("manual")} />
              Atur sendiri
            </label>
          </div>
          {choice === "manual" && (
            <div className="manual" data-testid="beginner-manual">
              <div className="manual-field">
                <label htmlFor={`${ids}-stop`}>Stop pendek (menit per 100 km)</label>
                <input
                  id={`${ids}-stop`}
                  name="beginnerStopMinPer100Km"
                  type="number"
                  inputMode="decimal"
                  min={StopRateSchema.minValue ?? undefined}
                  max={StopRateSchema.maxValue ?? undefined}
                  step="any"
                  value={manualStop}
                  onChange={(e) => {
                    setManualStop(e.target.value);
                    setTouched((tt) => ({ ...tt, stop: true }));
                  }}
                  onBlur={() => setTouched((tt) => ({ ...tt, stop: true }))}
                  aria-invalid={Boolean(stopError)}
                  aria-describedby={stopError ? `${ids}-stop-err` : undefined}
                />
                {stopError && (
                  <small id={`${ids}-stop-err`} className="err" data-testid="beginner-stop-error">
                    {stopError}
                  </small>
                )}
              </div>
              <div className="manual-field">
                <label htmlFor={`${ids}-sleep-h`}>Tidur (jam)</label>
                <input
                  id={`${ids}-sleep-h`}
                  name="beginnerSleepHours"
                  type="number"
                  inputMode="decimal"
                  min={SLEEP_HOURS_MIN}
                  max={SLEEP_HOURS_MAX}
                  step={SLEEP_HOURS_STEP}
                  value={manualSleep}
                  onChange={(e) => {
                    setManualSleep(e.target.value);
                    setTouched((tt) => ({ ...tt, sleep: true }));
                  }}
                  onBlur={() => setTouched((tt) => ({ ...tt, sleep: true }))}
                  aria-invalid={Boolean(sleepError)}
                  aria-describedby={[sleepError ? `${ids}-sleep-err` : "", shortSleep ? `${ids}-short-sleep` : ""].filter(Boolean).join(" ") || undefined}
                />
                {sleepError && (
                  <small id={`${ids}-sleep-err`} className="err" data-testid="beginner-sleep-error">
                    {sleepError}
                  </small>
                )}
              </div>
            </div>
          )}
          {shortSleep && (
            <small id={`${ids}-short-sleep`} className="hint short-sleep" data-testid="beginner-short-sleep">
              Tidur pendek bikin perkiraan cenderung terlalu cepat, siapin cadangan waktu.
            </small>
          )}
        </fieldset>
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

      <div className="row">
        <button
          type="button"
          className="primary"
          onClick={onApply}
          disabled={blocked}
          aria-describedby={applyReason ? `${ids}-apply-why` : undefined}
          data-testid="beginner-apply"
        >
          Pakai pilihan ini
        </button>
        {applyReason && (
          <small id={`${ids}-apply-why`} className="err inline" data-testid="beginner-apply-reason">
            {applyReason}
          </small>
        )}
        <p className="hint" aria-live="polite" data-testid="beginner-status">
          {status}
        </p>
      </div>
      <p className="hint">Checkpoint, cutoff, dan semua angka detail ada di mode Lengkap.</p>
    </section>
  );
}
