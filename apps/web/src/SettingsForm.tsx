import { useMemo, useState, type ReactNode } from "react";
import { PlannerSettingsSchema, hostTimeZone, type CsvImportResult, type PlannerSettings } from "@urs/engine";
import type { WaypointCheckpoint } from "./sim.worker";
import {
  NIGHT_FIELDS,
  RIDER_ADVANCED_FIELDS,
  RIDER_BASIC_FIELDS,
  SLEEP_MODES,
  STOP_ADVANCED_FIELDS,
  ZONES,
  toCandidate,
  toDraft,
  usesClock,
  type Draft,
  type FieldSpec,
  type SleepMode,
} from "./settings/settingsDraft";
import { CheckpointEditor } from "./settings/CheckpointEditor";
import { PlannedSleepsEditor } from "./settings/PlannedSleepsEditor";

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

export function SettingsForm({ value, onValidChange, waypointCheckpoints, skippedWaypoints, onImportCsv, routeName, advancedExtra }: Props) {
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

  const numField = (f: FieldSpec) =>
    (!f.show || f.show(draft)) && (
      <label key={f.key}>
        <span className="field-label">
          {f.label}
          {f.hint && <small className="hint"> · {f.hint}</small>}
        </span>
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
            <span className="field-label">Mode pacing</span>
            <select value={draft.pacingMode} onChange={(e) => update({ ...draft, pacingMode: e.target.value === "speed" ? "speed" : "power" })}>
              <option value="speed">Speed (tanpa power meter)</option>
              <option value="power">Power (FTP × %)</option>
            </select>
          </label>
          {RIDER_BASIC_FIELDS.map(numField)}
        </div>
      </fieldset>

      <fieldset className="settings" aria-label="Event">
        <legend>
          Event{" "}
          {routeName ? (
            <small className="hint">· disimpan untuk rute "{routeName}"</small>
          ) : (
            <small className="hint">· belum ada rute; dipakai untuk rute baru berikutnya</small>
          )}
        </legend>
        <div className="grid">
          <label>
            <span className="field-label">Start (jam lokal event)</span>
            <input type="datetime-local" id="startLocal" name="startLocal" value={draft.startLocal} onChange={(e) => update({ ...draft, startLocal: e.target.value })} />
            {err("startLocal")}
          </label>
          <label>
            <span className="field-label">
              Time zone event <small className="hint"> · kosong = {hostTz}</small>
            </span>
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
            <span className="field-label">Mode tidur</span>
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
                <span className="field-label">
                  Mulai tidur jam <small className="hint"> · kalibrasi: 23:00, jam lokal event</small>
                </span>
                <input type="time" name="clockSleepStart" value={draft.clockSleepStart} onChange={(e) => update({ ...draft, clockSleepStart: e.target.value })} />
                {err("clockSleepStart")}
              </label>
              <label>
                <span className="field-label">
                  Bangun jam <small className="hint"> · kalibrasi: 05:00 (batas grid); kosong = durasi tetap</small>
                </span>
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
          <PlannedSleepsEditor
            sleeps={draft.plannedSleeps}
            errors={errors}
            onChange={(plannedSleeps) => update({ ...draft, plannedSleeps })}
          />
        )}
      </fieldset>

      <details className="settings" data-testid="advanced-settings">
        <summary>Pengaturan kalibrasi &amp; ekspor</summary>
        <p className="hint">Nilai di sini tetap dipakai meskipun panel ditutup. Untuk kalibrasi CdA, fatigue, stop, dan riding malam.</p>
        <div className="grid">
          {RIDER_ADVANCED_FIELDS.map(numField)}
          {STOP_ADVANCED_FIELDS.map(numField)}
        </div>
        <fieldset className="settings nested" aria-label="Malam">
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

      <CheckpointEditor
        checkpoints={draft.checkpoints}
        plannedOn={plannedOn}
        waypointCheckpoints={waypointCheckpoints}
        skippedWaypoints={skippedWaypoints}
        onImportCsv={onImportCsv}
        onChange={(checkpoints) => update({ ...draft, checkpoints })}
        errors={errors}
        otherErrors={otherErrors}
      />
    </div>
  );
}
