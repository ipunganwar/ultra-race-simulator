import { useState } from "react";
import { PlannerSettingsSchema, type PlannerSettings } from "@urs/engine";
import type { WaypointCheckpoint } from "./sim.worker";

type NonNumericKey =
  | "pacingMode"
  | "startLocal"
  | "schemaVersion"
  | "sleepMode"
  | "plannedSleeps"
  | "checkpoints"
  | "nightEnabled";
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

const RIDER_FIELDS: Field[] = [
  { key: "riderMassKg", label: "Massa rider (kg)", step: 0.5 },
  { key: "bikeGearMassKg", label: "Sepeda + bawaan (kg)", step: 0.5 },
  { key: "ftpW", label: "FTP (W)", step: 1, show: (d) => d.pacingMode === "power" },
  { key: "targetPctFtp", label: "Target % FTP", step: 1, hint: "placeholder", show: (d) => d.pacingMode === "power" },
  { key: "flatSpeedKmh", label: "Speed datar (km/h)", step: 0.5, show: (d) => d.pacingMode === "speed" },
  { key: "cdA", label: "CdA (m²)", step: 0.005, hint: "typical 0.25–0.33" },
  { key: "crr", label: "Crr", step: 0.0005, hint: "typical 0.004–0.005" },
  { key: "fatigueDecayPctPerHour", label: "Fatigue (%/jam)", step: 0.1, hint: "placeholder" },
  { key: "maxSpeedKmh", label: "Max speed turunan (km/h)", step: 1 },
];
const STOP_FIELDS: Field[] = [
  { key: "stopMinPer100Km", label: "Stop pendek (menit/100 km)", step: 1, hint: "placeholder; stop checkpoint ikut dihitung" },
  { key: "sleepAfterRidingHours", label: "Tidur tiap (jam riding)", step: 1, show: usesInterval },
  { key: "sleepDurationMin", label: "Durasi tidur interval (menit)", step: 5, show: usesInterval },
  { key: "cutoffMarginMin", label: "Margin cutoff (menit)", step: 5, hint: "di bawah ini = tipis" },
];
const NIGHT_FIELDS: Field[] = [
  { key: "nightPowerPct", label: "Power malam (% normal)", step: 1, hint: "placeholder" },
  { key: "nightMaxSpeedKmh", label: "Max speed malam (km/h)", step: 1, hint: "placeholder" },
];
const ALL_FIELDS = [...RIDER_FIELDS, ...STOP_FIELDS, ...NIGHT_FIELDS];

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
  sleepMode: SleepMode;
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
    sleepMode: s.sleepMode,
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
    sleepMode: d.sleepMode,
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
}

export function SettingsForm({ value, onValidChange, waypointCheckpoints, skippedWaypoints }: Props) {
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
              <option value="power">Power (FTP × %)</option>
              <option value="speed">Speed (tanpa power meter)</option>
            </select>
          </label>
          <label>
            Start (waktu lokal)
            <input type="datetime-local" name="startLocal" value={draft.startLocal} onChange={(e) => update({ ...draft, startLocal: e.target.value })} />
            {err("startLocal")}
          </label>
          {RIDER_FIELDS.map(numField)}
        </div>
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
                const mode: SleepMode = v === "planned" || v === "both" || v === "none" ? v : "interval";
                update({ ...draft, sleepMode: mode });
              }}
            >
              <option value="interval">Tiap N jam riding</option>
              <option value="planned">Di km / checkpoint pilihan</option>
              <option value="both">Keduanya</option>
              <option value="none">Tanpa tidur</option>
            </select>
          </label>
          {STOP_FIELDS.map(numField)}
        </div>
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

      <fieldset className="settings" aria-label="Checkpoint">
        <legend>Checkpoint</legend>
        <div className="row">
          {waypointCheckpoints.length > 0 && (
            <button
              type="button"
              onClick={() =>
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
                })
              }
            >
              Ambil dari waypoint GPX ({waypointCheckpoints.length})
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
          {skippedWaypoints.length > 0 && (
            <small className="hint" data-testid="skipped-waypoints">
              Waypoint dilewati (&gt; 2 km dari rute): {skippedWaypoints.map((s) => `${s.name} (${(s.offsetM / 1000).toFixed(1)} km)`).join(", ")}
            </small>
          )}
        </div>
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
        <p className="hint">Checkpoint disimpan bareng settings (belum per-rute). Stop di checkpoint ikut dihitung ke jatah stop pendek; total stop = max(jatah, total stop checkpoint).</p>
      </fieldset>
    </div>
  );
}
