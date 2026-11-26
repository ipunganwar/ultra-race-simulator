import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  PlannerSettingsSchema,
  SLEEP_HOURS_NONE,
  beginnerPreset,
  climbSpeedBounds,
  climbSpeedFromSettings,
  stopRateFromTotalHours,
  totalHoursFromStopRate,
  type BeginnerInput,
  type PlannerSettings,
  type PresetLevel,
  type RestStyle,
} from "@urs/engine";
import { ConfidenceBadge, ROUGH_HINT, isRough } from "./ConfidenceBadge";
import { tryEngine, usableRouteKm } from "./engineResult";
import {
  CALIBRATED_COMBOS,
  LEVEL_LABELS,
  REST_LABELS,
  SHORT_SLEEP_MAX_H,
  StopRateSchema,
  applyPreset,
  climbProblem,
  defaultChoice,
  flatProblem,
  fmtHours,
  fmtNum,
  hasCustomSettings,
  inputNum,
  massProblem,
  matchesPreset,
  parseField,
  prefillSleep,
  presetFlat,
  sleepProblem,
  storedChoice,
  storedSpeedManual,
  tryApply,
  type BeginnerPreview,
  type SleepChoice,
} from "./beginner/beginnerLogic";
import { SpeedSection } from "./beginner/SpeedSection";
import { RestSection } from "./beginner/RestSection";

export { applyPreset, matchesPreset, parseField, type BeginnerPreview };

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
  const [flatRaw, setFlatRaw] = useState<string>(() =>
    applied?.flatSpeedKmh !== undefined ? String(applied.flatSpeedKmh) : applied && storedSpeedManual(applied) ? presetFlat(applied.level, applied.restStyle) : "",
  );
  const [flatDirty, setFlatDirty] = useState<boolean>(applied?.flatSpeedKmh !== undefined);
  const [climbRaw, setClimbRaw] = useState<string>(applied?.climbSpeedKmh === undefined ? "" : String(applied.climbSpeedKmh));
  const [climbDirty, setClimbDirty] = useState<boolean>(applied?.climbSpeedKmh !== undefined);
  const [restRaw, setRestRaw] = useState<string | null>(null);
  const [restoredRate, setRestoredRate] = useState<number | undefined>(applied?.stopMinPer100Km);
  const prevRouteName = useRef<string | null>(routeName);
  useEffect(() => {
    if (prevRouteName.current !== null && routeName !== null && prevRouteName.current !== routeName) {
      setRestRaw(null);
      setTouched((t) => (t.rest ? { ...t, rest: false } : t));
    }
    prevRouteName.current = routeName;
  }, [routeName]);
  const [sleepRaw, setSleepRaw] = useState<string>(applied?.sleepHours === undefined ? "" : String(applied.sleepHours));
  const [touched, setTouched] = useState<Record<Field, boolean>>(NO_TOUCH);
  const [status, setStatus] = useState<string | null>(null);
  const [applyTried, setApplyTried] = useState(false);

  const touch = (f: Field): void => setTouched((t) => (t[f] ? t : { ...t, [f]: true }));

  const manual = choice === "manual";
  const sentLevel: PresetLevel = speedManual ? "sedang" : level;
  const massKg = parseField(mass);
  const massError = massProblem(massKg);
  const riderMass = massError ? value.riderMassKg : (massKg ?? value.riderMassKg);

  // ---- Atur sendiri values (each optional; empty = preset). Validated with engine schemas BEFORE any engine call.
  const flatValue = speedManual ? parseField(flatRaw) : undefined;
  const flatErr = speedManual ? flatProblem(flatValue) : null;
  const sleepValue = manual ? parseField(sleepRaw) : undefined;
  const sleepErr = manual ? sleepProblem(sleepValue) : null;
  const sleepHours: number | undefined = manual ? (sleepErr ? undefined : sleepValue) : choice === "pagi" ? undefined : choice === "none" ? SLEEP_HOURS_NONE : choice;

  // Per-route conversions only with a usable distance (> 0 km).
  const restKm = usableRouteKm(routeKm);
  const restDisabledReason =
    routeKm === null ? "Buka rute dulu: jam istirahat dihitung dari jarak rute." : restKm === null ? "Jarak rute 0 km, istirahat total nggak bisa dihitung." : null;
  let restErr: string | null = null;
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
  const applyReason = !applyTried || !applyBlocked
    ? null
    : firstInvalid
      ? `Perbaiki ${APPLY_FIELD_NAMES[firstInvalid]} dulu.`
      : generalErr
        ? `Pilihan ini belum bisa dihitung: ${generalErr}`
        : "Perbaiki isian dulu.";

  const shortSleep = sleepHours !== undefined && sleepHours > SLEEP_HOURS_NONE && sleepHours <= SHORT_SLEEP_MAX_H;
  const noSleep = sleepHours === SLEEP_HOURS_NONE;
  const sleepCountHint = manual && previewSleepCount !== null && previewSleepCount > 0 ? `sekitar ${fmtNum(previewSleepCount)} kali tidur di rute ini` : null;

  function onRestStyle(r: RestStyle): void {
    if (r !== restStyle) {
      setRestRaw(null);
      setRestoredRate(undefined);
      setTouched((t) => ({ ...t, rest: false }));
    }
    setRestStyle(r);
    if (choice === "pagi" && defaultChoice(r) !== "pagi") setChoice(defaultChoice(r));
  }

  function onChoice(c: SleepChoice): void {
    if (c === "manual" && choice !== "manual") {
      setSleepRaw(prefillSleep(choice, sentLevel, restStyle));
      setTouched((t) => ({ ...t, sleep: false }));
    }
    setChoice(c);
  }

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
      `Preset dipakai: ${speedManual ? "speed atur sendiri" : LEVEL_LABELS[level].title}, ${REST_LABELS[restStyle].title}, ${sleepHours === undefined ? "tidur sampai pagi" : sleepHours === SLEEP_HOURS_NONE ? "tanpa tidur" : `tidur ${fmtHours(sleepHours)}`}${extra.length ? `, ${extra.join(", ")}` : ""}.`,
    );
  }

  return (
    <section className="settings beginner" aria-labelledby={`${ids}-title`} data-testid="beginner-panel">
      <div className="panel-head">
        <h2 id={`${ids}-title`}>Mode Pemula</h2>
        <p className="hint">Jawab 4 pertanyaan singkat untuk estimasi cepat.</p>
      </div>

      <div className="q">
        <p className="q-title">1. Rute</p>
        {routeName ? (
          <div className="route-card-inline">
            <p className="route-card-name" data-testid="beginner-route">
              <span>{routeName}</span>{" "}
              <label className="button" htmlFor="route-file">
                Ganti rute
              </label>
            </p>
            {routeKm !== null && (
              <p className="route-facts" data-testid="beginner-route-facts">
                {fmtNum(Math.round(routeKm * 10) / 10)} km · tanjakan {fmtNum(Math.round(routeAscentM ?? 0))} m
              </p>
            )}
          </div>
        ) : (
          <div>
            <label className="button" htmlFor="route-file">
              Pilih file rute (GPX/FIT)
            </label>
          </div>
        )}
      </div>

      <div className="q">
        <label htmlFor="startLocal" className="q-title">
          2. Kapan start? <small className="hint">(jam lokal event)</small>
        </label>
        <input type="datetime-local" id="startLocal" name="startLocal" value={value.startLocal} onChange={(e) => onStart(e.target.value)} />
        <div className="quick-chips" role="group" aria-label="Pilihan cepat waktu start">
          {[
            { label: "Besok 05:00", days: 1, hh: "05:00" },
            { label: "Besok 06:00", days: 1, hh: "06:00" },
            { label: "Malam 18:00", days: 1, hh: "18:00" },
          ].map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="quick-chip"
              onClick={() => {
                const d = new Date();
                d.setDate(d.getDate() + preset.days);
                const y = d.getFullYear();
                const m = String(d.getMonth() + 1).padStart(2, "0");
                const day = String(d.getDate()).padStart(2, "0");
                onStart(`${y}-${m}-${day}T${preset.hh}`);
              }}
            >
              {preset.label}
            </button>
          ))}
          {value.startLocal && (
            <button type="button" className="quick-chip clear" onClick={() => onStart("")}>
              Kosongkan
            </button>
          )}
        </div>
      </div>

      <SpeedSection
        ids={ids}
        level={level}
        speedManual={speedManual}
        onSpeed={onSpeed}
        flatRaw={flatRaw}
        flatValue={flatValue}
        baseSettings={baseSettings}
        onFlatChange={(raw) => {
          setFlatRaw(raw);
          setFlatDirty(true);
          touch("flat");
        }}
        onFlatBlur={() => touch("flat")}
        flatErr={shown.flat}
        climbShown={climbShown}
        climbDirty={climbDirty}
        climbDisabledReason={climbDisabledReason}
        climbBounds={bounds?.ok ? bounds.value : null}
        onClimbChange={(raw) => {
          setClimbRaw(raw);
          setClimbDirty(true);
          touch("climb");
        }}
        onClimbBlur={() => touch("climb")}
        climbErr={shown.climb}
      />

      <RestSection
        ids={ids}
        restStyle={restStyle}
        onRestStyle={onRestStyle}
        choice={choice}
        onChoice={onChoice}
        manual={manual}
        sleepRaw={sleepRaw}
        onSleepChange={(raw) => {
          setSleepRaw(raw);
          touch("sleep");
        }}
        onSleepBlur={() => touch("sleep")}
        sleepErr={shown.sleep}
        sleepCountHint={sleepCountHint}
        shortSleep={shortSleep}
        noSleep={noSleep}
        restShown={restShown}
        restMax={restMax}
        restDisabledReason={restDisabledReason}
        onRestChange={(raw) => {
          setRestRaw(raw);
          touch("rest");
        }}
        onRestBlur={() => touch("rest")}
        restErr={shown.rest}
      />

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
        <div className="q confidence-box" data-testid="beginner-preview">
          <p className="confidence-row">
            <span>Tingkat keyakinan:</span>{" "}
            <ConfidenceBadge confidence={preview.meta.confidence} hintId={`${ids}-rough`} testId="beginner-confidence" />
          </p>
          {isRough(preview.meta.confidence) && (
            <p id={`${ids}-rough`} className="confidence-hint" data-testid="beginner-rough-hint">
              {ROUGH_HINT}
              {CALIBRATED_COMBOS && ` Kombinasi yang sudah dikalibrasi: ${CALIBRATED_COMBOS}.`}
            </p>
          )}
          {(preview.meta.notes.length > 0 || preview.meta.sources.length > 0) && (
            <details className="source-details">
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
