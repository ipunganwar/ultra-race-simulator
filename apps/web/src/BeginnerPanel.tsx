import { useId, useState } from "react";
import { ZodError } from "zod";
import {
  DEFAULT_PLANNER_SETTINGS,
  PRESET_LEVELS,
  PlannerSettingsSchema,
  REST_STYLES,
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

function previewPreset(value: PlannerSettings, input: BeginnerInput, massKg: number | undefined): { preset: PresetResult } | { error: string } {
  if (massKg !== undefined && !Number.isFinite(massKg)) return { error: "Berat badan harus berupa angka." };
  try {
    return { preset: applyPreset(value, input).preset };
  } catch (e) {
    // beginnerPreset throws a ZodError when massKg is outside the schema range; anything else is a bug.
    if (!(e instanceof ZodError)) throw e;
    return { error: "Berat badan di luar rentang yang didukung. Cek lagi angkanya, atau kosongkan saja." };
  }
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
  const [mass, setMass] = useState<string>(applied?.massKg === undefined ? "" : String(applied.massKg));
  const [status, setStatus] = useState<string | null>(null);

  const massKg = mass.trim() === "" ? undefined : Number(mass);
  const input: BeginnerInput = massKg === undefined ? { level, restStyle } : { level, restStyle, massKg };
  // Pure and cheap (one schema parse), so it is simply recomputed on every render.
  const preview = previewPreset(value, input, massKg);
  const massError = "error" in preview ? preview.error : null;

  function onStart(startLocal: string): void {
    const r = PlannerSettingsSchema.safeParse({ ...value, startLocal });
    if (r.success) onValidChange(r.data);
  }

  function onApply(): void {
    if (massError) return;
    if (hasCustomSettings(value, applied) && !window.confirm("Pengaturan rider dan tidur yang sudah kamu ubah akan diganti preset ini. Checkpoint, waktu start, dan time zone tetap. Lanjut?")) return;
    const { settings } = applyPreset(value, input);
    onValidChange(settings);
    onApplied(input);
    setStatus(`Preset dipakai: ${LEVEL_LABELS[level].title}, ${REST_LABELS[restStyle].title}.`);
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
              <input type="radio" name={`${ids}-rest`} value={r} checked={restStyle === r} onChange={() => setRestStyle(r)} />
              <span className="choice-text">
                {REST_LABELS[r].title}
                <small className="hint choice-hint">{REST_LABELS[r].hint}</small>
              </span>
            </label>
          ))}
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

      {"preset" in preview && (
        <div className="q" data-testid="beginner-preview">
          <p>
            Tingkat keyakinan: <ConfidenceBadge confidence={preview.preset.meta.confidence} hintId={`${ids}-rough`} testId="beginner-confidence" />
          </p>
          {isRough(preview.preset.meta.confidence) && (
            <p id={`${ids}-rough`} className="confidence-hint" data-testid="beginner-rough-hint">
              {ROUGH_HINT}
              {CALIBRATED_COMBOS && ` Kombinasi yang sudah dikalibrasi: ${CALIBRATED_COMBOS}.`}
            </p>
          )}
          {(preview.preset.meta.notes.length > 0 || preview.preset.meta.sources.length > 0) && (
            <details>
              <summary>Dari mana angkanya?</summary>
              <ul>
                {preview.preset.meta.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
                {preview.preset.meta.sources.map((s) => (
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
          disabled={Boolean(massError)}
          aria-describedby={massError ? `${ids}-apply-why` : undefined}
          data-testid="beginner-apply"
        >
          Pakai pilihan ini
        </button>
        {massError && (
          <small id={`${ids}-apply-why`} className="err inline" data-testid="beginner-apply-reason">
            Perbaiki berat badan dulu.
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
