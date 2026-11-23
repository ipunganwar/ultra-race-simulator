import { useMemo, useState, type ChangeEvent, type ReactNode } from "react";
import { PlannerSettingsSchema, fmtCsvIssue, hostTimeZone, type CsvImportResult, type PlannerSettings } from "@urs/engine";
import type { WaypointCheckpoint } from "./sim.worker";

type NonNumericKey =
  | "pacingMode"
  | "startLocal"
  | "timeZone"
  | "schemaVersion"
  | "sleepMode"
  | "plannedSleeps"
  | "checkpoints"
  | "nightEnabled"
  | "clockSleepStart"
  | "clockWake";
type NumericKey = Exclude<keyof PlannerSettings, NonNumericKey>;
type SleepMode = PlannerSettings["sleepMode"];
type CutoffKind = PlannerSettings["checkpoints"][number]["cutoffKind"];

interface Field {
  key: NumericKey;
  label: string;
  step: number;
  hint?: string;
  show?: (d: Draft) => boolean;
}

const usesInterval = (d: Draft): boolean => d.sleepMode === "interval" || d.sleepMode === "both";
const usesClock = (d: Draft): boolean => d.sleepMode === "clock";
/** Interval rule in use: interval/both, or clock mode without a start time (engine fallback). */
const intervalRuleOn = (d: Draft): boolean => usesInterval(d) || (usesClock(d) && d.startLocal === "");
const SLEEP_MODES: readonly SleepMode[] = ["interval", "planned", "both", "clock", "none"];

const RIDER_BASIC_FIELDS: Field[] = [
  { key: "riderMassKg", label: "Massa rider (kg)", step: 0.5, hint: "kamu: 82" },
  { key: "bikeGearMassKg", label: "Sepeda (kg)", step: 0.5, hint: "kamu: ~11" },
  { key: "luggageKg", label: "Bawaan: tas, air, makanan (kg)", step: 0.5, hint: "placeholder 0, belum diketahui" },
  { key: "flatSpeedKmh", label: "Speed datar di awal (km/h)", step: 0.5, hint: "kalibrasi: 24", show: (d) => d.pacingMode === "speed" },
  { key: "ftpW", label: "FTP (W)", step: 1, show: (d) => d.pacingMode === "power" },
  { key: "targetPctFtp", label: "Target % FTP", step: 1, hint: "placeholder", show: (d) => d.pacingMode === "power" },
];
const RIDER_ADVANCED_FIELDS: Field[] = [
  { key: "cdA", label: "CdA (m²)", step: 0.005, hint: "typical 0.25–0.33" },
  { key: "crr", label: "Crr", step: 0.0005, hint: "typical 0.004–0.005" },
  { key: "fatigueDecayPctPerHour", label: "Fatigue (%/jam riding)", step: 0.1, hint: "kalibrasi: 1.8" },
  { key: "climbPowerPct", label: "Power tanjakan (% base)", step: 5, hint: "kalibrasi: 160" },
  { key: "descentPowerPct", label: "Power turunan (% base)", step: 5, hint: "kalibrasi: 10" },
  { key: "gradeThresholdPct", label: "Mulai tanjakan/turunan (± %)", step: 0.5, hint: "kalibrasi: 1" },
  { key: "maxSpeedKmh", label: "Max speed (km/h)", step: 1, hint: "kalibrasi: 30 (ngerem di turunan)" },
];
const STOP_ADVANCED_FIELDS: Field[] = [
  { key: "stopMinPer100Km", label: "Stop pendek (menit/100 km)", step: 1, hint: "kalibrasi: 130; stop checkpoint ikut dihitung" },
  { key: "sleepAfterRidingHours", label: "Tidur tiap (jam riding)", step: 1, hint: "kalibrasi: 11", show: intervalRuleOn },
  { key: "sleepDurationMin", label: "Durasi tidur interval (menit)", step: 5, hint: "kalibrasi: 465; mode jam: dipakai kalau jam bangun kosong", show: (d) => intervalRuleOn(d) || (usesClock(d) && d.clockWake === "") },
  { key: "clockMinRidingH", label: "Min. riding sebelum tidur (jam)", step: 0.5, hint: "kalibrasi: 6 (lemah)", show: usesClock },
  { key: "clockWindowH", label: "Jendela tidur (jam)", step: 0.5, hint: "placeholder: 4", show: usesClock },
  { key: "sleepMinDurationMin", label: "Durasi tidur min (menit)", step: 15, hint: "placeholder: 180", show: usesClock },
  { key: "sleepMaxDurationMin", label: "Durasi tidur max (menit)", step: 15, hint: "placeholder: 600", show: usesClock },
  { key: "clockMaxAwakeH", label: "Paksa tidur setelah melek (jam)", step: 1, hint: "safety, placeholder: 30", show: usesClock },
  { key: "clockSkipIfFinishWithinH", label: "Gas terus kalau finish < (jam)", step: 0.5, hint: "kalibrasi: 0", show: usesClock },
  { key: "cutoffMarginMin", label: "Margin cutoff (menit)", step: 5, hint: "di bawah ini = tipis" },
];
const NIGHT_FIELDS: Field[] = [
  { key: "nightPowerPct", label: "Power malam (% normal)", step: 1, hint: "kalibrasi: 89" },
  { key: "nightMaxSpeedKmh", label: "Max speed malam (km/h)", step: 1, hint: "placeholder" },
];
const ALL_FIELDS = [...RIDER_BASIC_FIELDS, ...RIDER_ADVANCED_FIELDS, ...STOP_ADVANCED_FIELDS, ...NIGHT_FIELDS];

interface CpDraft {
  id: string;
  name: string;
  km: string;
  stopMin: string;
  sleepMin: string;
  cutoffKind: CutoffKind;
  cutoffElapsedH: string;
  cutoffLocal: string;
}
interface SleepDraft {
  key: string;
  km: string;
  durationMin: string;
}
interface Draft {
  num: Record<NumericKey, string>;
  pacingMode: PlannerSettings["pacingMode"];
  startLocal: string;
  timeZone: string;
  sleepMode: SleepMode;
  clockSleepStart: string;
  clockWake: string;
  nightEnabled: boolean;
  checkpoints: CpDraft[];
  plannedSleeps: SleepDraft[];
}

let seq = 0;
const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

function toDraft(s: PlannerSettings): Draft {
  const num = {} as Record<NumericKey, string>;
  for (const f of ALL_FIELDS) num[f.key] = String(s[f.key]);
  return {
    num,
    pacingMode: s.pacingMode,
    startLocal: s.startLocal,
    timeZone: s.timeZone,
    sleepMode: s.sleepMode,
    clockSleepStart: s.clockSleepStart,
    clockWake: s.clockWake,
    nightEnabled: s.nightEnabled,
    checkpoints: s.checkpoints.map((c) => ({
      id: c.id,
      name: c.name,
      km: String(c.km),
      stopMin: String(c.stopMin),
      sleepMin: String(c.sleepMin),
      cutoffKind: c.cutoffKind,
      cutoffElapsedH: c.cutoffElapsedH === undefined ? "" : String(c.cutoffElapsedH),
      cutoffLocal: c.cutoffLocal ?? "",
    })),
    plannedSleeps: s.plannedSleeps.map((p) => ({ key: newId("sl"), km: String(p.km), durationMin: String(p.durationMin) })),
  };
}

const optNum = (s: string): number | undefined => (s.trim() === "" ? undefined : Number(s));

function toCandidate(d: Draft, base: PlannerSettings): Record<string, unknown> {
  const c: Record<string, unknown> = {
    ...base,
    pacingMode: d.pacingMode,
    startLocal: d.startLocal,
    timeZone: d.timeZone.trim(),
    sleepMode: d.sleepMode,
    clockSleepStart: d.clockSleepStart,
    clockWake: d.clockWake,
    nightEnabled: d.nightEnabled,
    checkpoints: d.checkpoints.map((cp) => ({
      id: cp.id,
      name: cp.name,
      km: optNum(cp.km),
      stopMin: optNum(cp.stopMin),
      sleepMin: optNum(cp.sleepMin),
      cutoffKind: cp.cutoffKind,
      cutoffElapsedH: cp.cutoffKind === "elapsed" ? optNum(cp.cutoffElapsedH) : undefined,
      cutoffLocal: cp.cutoffKind === "clock" && cp.cutoffLocal ? cp.cutoffLocal : undefined,
    })),
    plannedSleeps: d.plannedSleeps.map((p) => ({ km: optNum(p.km), durationMin: optNum(p.durationMin) })),
  };
  for (const f of ALL_FIELDS) c[f.key] = optNum(d.num[f.key]);
  return c;
}

interface Props {
  value: PlannerSettings;
  /** Called only with values that pass the zod schema. */
  onValidChange: (s: PlannerSettings) => void;
  /** GPX waypoints snapped to the current route. */
  waypointCheckpoints: WaypointCheckpoint[];
  skippedWaypoints: { name: string; offsetM: number }[];
  /** Parse a checkpoint CSV against the current route (worker). */
  onImportCsv: (text: string) => Promise<CsvImportResult>;
  /** Label of the route this plan belongs to, or null when no route is open. */
  routeName: string | null;
  /** Export/import controls rendered inside the closed-by-default "Pengaturan kalibrasi & ekspor" panel. */
  advancedExtra?: ReactNode;
}

const ZONES: string[] = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
})();

export function SettingsForm({ value, onValidChange, waypointCheckpoints, skippedWaypoints, onImportCsv, routeName, advancedExtra }: Props) {
  const [csvMsg, setCsvMsg] = useState<{ ok?: string; errors?: string[]; warnings?: string[] } | null>(null);
  const hostTz = useMemo(hostTimeZone, []);
  const [draft, setDraft] = useState<Draft>(() => toDraft(value));
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [syncedFrom, setSyncedFrom] = useState(value);

  // External replacement (e.g. import): reset the draft.
  if (value !== syncedFrom) {
    setSyncedFrom(value);
    setDraft(toDraft(value));
    setErrors({});
  }

  function update(next: Draft): void {
    setDraft(next);
    const r = PlannerSettingsSchema.safeParse(toCandidate(next, value));
    if (r.success) {
      setErrors({});
      setSyncedFrom(r.data);
      onValidChange(r.data);
    } else {
      const e: Record<string, string> = {};
      for (const issue of r.error.issues) e[issue.path.join(".")] ??= issue.message;
      setErrors(e);
    }
  }

  async function onCsv(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 256 * 1024) {
      setCsvMsg({ errors: ["File terlalu besar (maks 256 KB)."] });
      return;
    }
    const res = await onImportCsv(await file.text());
    const warnings = res.warnings.map(fmtCsvIssue);
    if (res.errors.length > 0) {
      setCsvMsg({ errors: res.errors.map(fmtCsvIssue), warnings });
      return;
    }
    if (draft.checkpoints.length > 0 && !window.confirm(`Ganti ${draft.checkpoints.length} checkpoint yang ada dengan ${res.checkpoints.length} dari CSV?`)) return;
    const next: Draft = {
      ...draft,
      checkpoints: res.checkpoints.map((c) => ({
        id: newId("csv"),
        name: c.name,
        km: String(c.km),
        stopMin: String(c.stopMin),
        sleepMin: String(c.sleepMin),
        cutoffKind: c.cutoffKind,
        cutoffElapsedH: c.cutoffElapsedH === undefined ? "" : String(c.cutoffElapsedH),
        cutoffLocal: c.cutoffLocal ?? "",
      })),
    };
    update(next);
    setCsvMsg({ ok: `${res.checkpoints.length} checkpoint diimpor dari ${file.name}.`, warnings });
  }

  const setCp = (i: number, patch: Partial<CpDraft>): void =>
    update({ ...draft, checkpoints: draft.checkpoints.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const setSleep = (i: number, patch: Partial<SleepDraft>): void =>
    update({ ...draft, plannedSleeps: draft.plannedSleeps.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  const numField = (f: Field) =>
    (!f.show || f.show(draft)) && (
      <label key={f.key}>
        {f.label}
        {f.hint && <small className="hint"> · {f.hint}</small>}
        <input
          type="number"
          step={f.step}
          name={f.key}
          value={draft.num[f.key]}
          onChange={(e) => update({ ...draft, num: { ...draft.num, [f.key]: e.target.value } })}
          aria-invalid={Boolean(errors[f.key])}
        />
        {errors[f.key] && <small className="err">{errors[f.key]}</small>}
      </label>
    );
  const err = (path: string) => errors[path] && <small className="err">{errors[path]}</small>;
  const plannedOn = draft.sleepMode === "planned" || draft.sleepMode === "both";
  const otherErrors = Object.keys(errors).filter((k) => k === "checkpoints" || k === "plannedSleeps");

  return (
    <div className="settings-wrap">
      <fieldset className="settings" aria-label="Rider">
        <legend>Rider</legend>
        <div className="grid">
          <label>
            Mode pacing
            <select value={draft.pacingMode} onChange={(e) => update({ ...draft, pacingMode: e.target.value === "speed" ? "speed" : "power" })}>
              <option value="speed">Speed (tanpa power meter)</option>
              <option value="power">Power (FTP × %)</option>
            </select>
          </label>
          {RIDER_BASIC_FIELDS.map(numField)}
        </div>
      </fieldset>

      <fieldset className="settings" aria-label="Event">
        <legend>Event {routeName ? <small className="hint">· disimpan untuk rute "{routeName}"</small> : <small className="hint">· belum ada rute; dipakai untuk rute baru berikutnya</small>}</legend>
        <div className="grid">
          <label>
            Start (jam lokal event)
            <input type="datetime-local" id="startLocal" name="startLocal" value={draft.startLocal} onChange={(e) => update({ ...draft, startLocal: e.target.value })} />
            {err("startLocal")}
          </label>
          <label>
            Time zone event
            <small className="hint"> · kosong = {hostTz}</small>
            <input
              name="timeZone"
              list="tz-list"
              placeholder={hostTz}
              value={draft.timeZone}
              onChange={(e) => update({ ...draft, timeZone: e.target.value })}
              aria-invalid={Boolean(errors["timeZone"])}
            />
            <datalist id="tz-list">
              {ZONES.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
            {err("timeZone")}
          </label>
        </div>
        <p className="hint">Start, cutoff jam dinding, dan jam tiba memakai time zone ini (bukan time zone perangkat). Pergantian DST ikut dihitung.</p>
      </fieldset>

      <fieldset className="settings" aria-label="Stop & tidur">
        <legend>Stop &amp; tidur</legend>
        <div className="grid">
          <label>
            Mode tidur
            <select
              name="sleepMode"
              value={draft.sleepMode}
              onChange={(e) => {
                const v = e.target.value;
                const mode: SleepMode = SLEEP_MODES.find((m) => m === v) ?? "interval";
                update({ ...draft, sleepMode: mode });
              }}
            >
              <option value="interval">Tiap N jam riding</option>
              <option value="planned">Di km / checkpoint pilihan</option>
              <option value="both">Keduanya</option>
              <option value="clock">Jam tertentu (malam)</option>
              <option value="none">Tanpa tidur</option>
            </select>
          </label>
          {usesClock(draft) && (
            <>
              <label>
                Mulai tidur jam
                <small className="hint"> · kalibrasi: 23:00, jam lokal event</small>
                <input type="time" name="clockSleepStart" value={draft.clockSleepStart} onChange={(e) => update({ ...draft, clockSleepStart: e.target.value })} />
                {err("clockSleepStart")}
              </label>
              <label>
                Bangun jam
                <small className="hint"> · kalibrasi: 05:00 (batas grid); kosong = durasi tetap</small>
                <input type="time" name="clockWake" value={draft.clockWake} onChange={(e) => update({ ...draft, clockWake: e.target.value })} />
                {err("clockWake")}
              </label>
            </>
          )}
        </div>
        {usesClock(draft) && !draft.startLocal && (
          <p className="hint" data-testid="clock-needs-start">
            Mode jam butuh waktu start (bagian Event). Sebelum diisi, dipakai aturan interval (tiap N jam riding).
          </p>
        )}
        {plannedOn && (
          <div className="sub">
            <strong>Tidur terencana</strong> <small className="hint">· atau isi kolom "Tidur" di checkpoint</small>
            {draft.plannedSleeps.map((p, i) => (
              <div className="row" key={p.key} data-testid="sleep-row">
                <label>
                  Km
                  <input type="number" name="sleep-km" value={p.km} onChange={(e) => setSleep(i, { km: e.target.value })} />
                  {err(`plannedSleeps.${i}.km`)}
                </label>
                <label>
                  Durasi (menit)
                  <input type="number" name="sleep-duration" value={p.durationMin} onChange={(e) => setSleep(i, { durationMin: e.target.value })} />
                  {err(`plannedSleeps.${i}.durationMin`)}
                </label>
                <button type="button" onClick={() => update({ ...draft, plannedSleeps: draft.plannedSleeps.filter((_, j) => j !== i) })}>
                  Hapus
                </button>
              </div>
            ))}
            <button type="button" onClick={() => update({ ...draft, plannedSleeps: [...draft.plannedSleeps, { key: newId("sl"), km: "", durationMin: "90" }] })}>
              + Tidur
            </button>
          </div>
        )}
      </fieldset>

      <details className="settings" data-testid="advanced-settings">
        <summary>Pengaturan kalibrasi &amp; ekspor</summary>
        <p className="hint">Nilai di sini tetap dipakai meskipun panel ditutup. Untuk kalibrasi CdA, fatigue, stop, dan riding malam.</p>
        <div className="grid">
          {RIDER_ADVANCED_FIELDS.map(numField)}
          {STOP_ADVANCED_FIELDS.map(numField)}
        </div>
        <fieldset className="settings" aria-label="Malam">
          <legend>Riding malam</legend>
          <div className="grid">
            <label className="inline">
              <input type="checkbox" name="nightEnabled" checked={draft.nightEnabled} onChange={(e) => update({ ...draft, nightEnabled: e.target.checked })} />
              Hitung efek malam (butuh waktu start)
            </label>
            {draft.nightEnabled && NIGHT_FIELDS.map(numField)}
          </div>
        </fieldset>
        {advancedExtra}
      </details>

      <fieldset className="settings" aria-label="Checkpoint">
        <legend>Checkpoint</legend>
        <div className="row">
          {waypointCheckpoints.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (
                  draft.checkpoints.length > 0 &&
                  !window.confirm(`Ganti ${draft.checkpoints.length} checkpoint yang ada dengan ${waypointCheckpoints.length} dari waypoint?`)
                )
                  return;
                update({
                  ...draft,
                  checkpoints: waypointCheckpoints.map((w) => ({
                    id: newId("wpt"),
                    name: w.name,
                    km: String(w.km),
                    stopMin: "0",
                    sleepMin: "0",
                    cutoffKind: "none",
                    cutoffElapsedH: "",
                    cutoffLocal: "",
                  })),
                });
              }}
            >
              Ambil dari waypoint GPX/FIT ({waypointCheckpoints.length})
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              update({
                ...draft,
                checkpoints: [
                  ...draft.checkpoints,
                  { id: newId("cp"), name: `CP ${draft.checkpoints.length + 1}`, km: "", stopMin: "0", sleepMin: "0", cutoffKind: "none", cutoffElapsedH: "", cutoffLocal: "" },
                ],
              })
            }
          >
            + Checkpoint
          </button>
          <label className="button">
            Import CSV
            <input type="file" accept=".csv,text/csv" name="cp-csv" hidden onChange={(e) => void onCsv(e)} />
          </label>
          {skippedWaypoints.length > 0 && (
            <small className="hint" data-testid="skipped-waypoints">
              Waypoint dilewati (&gt; 2 km dari rute): {skippedWaypoints.map((s) => `${s.name} (${(s.offsetM / 1000).toFixed(1)} km)`).join(", ")}
            </small>
          )}
        </div>
        {csvMsg?.ok && (
          <p className="hint" data-testid="csv-result">
            {csvMsg.ok}
          </p>
        )}
        {csvMsg?.errors && (
          <div className="warn" role="alert" data-testid="csv-errors">
            <strong>CSV tidak diimpor ({csvMsg.errors.length} masalah):</strong>
            <ul>
              {csvMsg.errors.slice(0, 30).map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </div>
        )}
        {csvMsg?.warnings && csvMsg.warnings.length > 0 && (
          <ul className="hint">
            {csvMsg.warnings.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        )}
        {draft.checkpoints.length > 0 && (
          <table className="cp-edit">
            <thead>
              <tr>
                <th>Nama</th>
                <th>Km</th>
                <th>Stop (mnt)</th>
                <th>Tidur (mnt)</th>
                <th>Cutoff</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.checkpoints.map((c, i) => (
                <tr key={c.id} data-testid="cp-row">
                  <td>
                    <input name="cp-name" value={c.name} onChange={(e) => setCp(i, { name: e.target.value })} aria-invalid={Boolean(errors[`checkpoints.${i}.name`])} />
                    {err(`checkpoints.${i}.name`)}
                  </td>
                  <td>
                    <input type="number" step={0.1} name="cp-km" value={c.km} onChange={(e) => setCp(i, { km: e.target.value })} aria-invalid={Boolean(errors[`checkpoints.${i}.km`])} />
                    {err(`checkpoints.${i}.km`)}
                  </td>
                  <td>
                    <input type="number" name="cp-stop" value={c.stopMin} onChange={(e) => setCp(i, { stopMin: e.target.value })} />
                    {err(`checkpoints.${i}.stopMin`)}
                  </td>
                  <td>
                    <input type="number" name="cp-sleep" value={c.sleepMin} onChange={(e) => setCp(i, { sleepMin: e.target.value })} disabled={!plannedOn} title={plannedOn ? "" : "Aktif di mode tidur 'planned' / 'keduanya'"} />
                    {err(`checkpoints.${i}.sleepMin`)}
                  </td>
                  <td>
                    <select
                      name="cp-cutoffKind"
                      value={c.cutoffKind}
                      onChange={(e) => {
                        const v = e.target.value;
                        setCp(i, { cutoffKind: v === "elapsed" || v === "clock" ? v : "none" });
                      }}
                    >
                      <option value="none">-</option>
                      <option value="elapsed">Jam sejak start</option>
                      <option value="clock">Jam dinding</option>
                    </select>
                    {c.cutoffKind === "elapsed" && (
                      <input type="number" step={0.5} name="cp-cutoffElapsedH" placeholder="jam" value={c.cutoffElapsedH} onChange={(e) => setCp(i, { cutoffElapsedH: e.target.value })} />
                    )}
                    {c.cutoffKind === "clock" && (
                      <input type="datetime-local" name="cp-cutoffLocal" value={c.cutoffLocal} onChange={(e) => setCp(i, { cutoffLocal: e.target.value })} />
                    )}
                    {err(`checkpoints.${i}.cutoffElapsedH`)}
                    {err(`checkpoints.${i}.cutoffLocal`)}
                  </td>
                  <td>
                    <button type="button" onClick={() => update({ ...draft, checkpoints: draft.checkpoints.filter((_, j) => j !== i) })}>
                      Hapus
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {otherErrors.map((k) => (
          <small key={k} className="err">
            {errors[k]}
          </small>
        ))}
        <p className="hint">Checkpoint, tidur terencana, start dan time zone disimpan per rute; data rider berlaku untuk semua rute. Format CSV: lihat README. Stop di checkpoint ikut dihitung ke jatah stop pendek; total stop = max(jatah, total stop checkpoint).</p>
      </fieldset>
    </div>
  );
}
