import { useState, type ChangeEvent } from "react";
import { PlannerSettingsSchema, type PlannerSettings } from "@urs/engine";

type NumericKey = Exclude<keyof PlannerSettings, "pacingMode" | "startLocal" | "schemaVersion">;

interface Field {
  key: NumericKey;
  label: string;
  step: number;
  hint?: string;
  mode?: PlannerSettings["pacingMode"];
}

const FIELDS: Field[] = [
  { key: "riderMassKg", label: "Massa rider (kg)", step: 0.5 },
  { key: "bikeGearMassKg", label: "Sepeda + bawaan (kg)", step: 0.5 },
  { key: "ftpW", label: "FTP (W)", step: 1, mode: "power" },
  { key: "targetPctFtp", label: "Target % FTP", step: 1, hint: "placeholder", mode: "power" },
  { key: "flatSpeedKmh", label: "Speed datar (km/h)", step: 0.5, mode: "speed" },
  { key: "cdA", label: "CdA (m²)", step: 0.005, hint: "typical 0.25–0.33" },
  { key: "crr", label: "Crr", step: 0.0005, hint: "typical 0.004–0.005" },
  { key: "fatigueDecayPctPerHour", label: "Fatigue (%/jam)", step: 0.1, hint: "placeholder" },
  { key: "stopMinPer100Km", label: "Stop (menit/100 km)", step: 1, hint: "placeholder" },
  { key: "sleepAfterRidingHours", label: "Tidur tiap (jam riding)", step: 1, hint: "0 = tanpa tidur" },
  { key: "sleepDurationMin", label: "Durasi tidur (menit)", step: 5 },
  { key: "maxSpeedKmh", label: "Max speed turunan (km/h)", step: 1 },
];

type Draft = Record<NumericKey, string> & { pacingMode: PlannerSettings["pacingMode"]; startLocal: string };

const toDraft = (s: PlannerSettings): Draft => {
  const d = { pacingMode: s.pacingMode, startLocal: s.startLocal } as Draft;
  for (const f of FIELDS) d[f.key] = String(s[f.key]);
  return d;
};

interface Props {
  value: PlannerSettings;
  /** Called only with values that pass the zod schema. */
  onValidChange: (s: PlannerSettings) => void;
}

export function SettingsForm({ value, onValidChange }: Props) {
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
    const candidate: Record<string, unknown> = { pacingMode: next.pacingMode, startLocal: next.startLocal };
    for (const f of FIELDS) candidate[f.key] = next[f.key].trim() === "" ? undefined : Number(next[f.key]);
    const r = PlannerSettingsSchema.safeParse(candidate);
    if (r.success) {
      setErrors({});
      setSyncedFrom(r.data);
      onValidChange(r.data);
    } else {
      const e: Record<string, string> = {};
      for (const issue of r.error.issues) {
        const k = String(issue.path[0] ?? "");
        e[k] ??= issue.message;
      }
      setErrors(e);
    }
  }

  const onNum = (key: NumericKey) => (e: ChangeEvent<HTMLInputElement>) => update({ ...draft, [key]: e.target.value });

  return (
    <fieldset className="settings" aria-label="Rider & strategy">
      <legend>Rider &amp; strategy</legend>
      <div className="grid">
        <label>
          Mode pacing
          <select
            value={draft.pacingMode}
            onChange={(e) => update({ ...draft, pacingMode: e.target.value === "speed" ? "speed" : "power" })}
          >
            <option value="power">Power (FTP × %)</option>
            <option value="speed">Speed (tanpa power meter)</option>
          </select>
        </label>
        <label>
          Start (waktu lokal)
          <input type="datetime-local" value={draft.startLocal} onChange={(e) => update({ ...draft, startLocal: e.target.value })} />
          {errors["startLocal"] && <small className="err">{errors["startLocal"]}</small>}
        </label>
        {FIELDS.filter((f) => !f.mode || f.mode === draft.pacingMode).map((f) => (
          <label key={f.key}>
            {f.label}
            {f.hint && <small className="hint"> · {f.hint}</small>}
            <input type="number" step={f.step} name={f.key} value={draft[f.key]} onChange={onNum(f.key)} aria-invalid={Boolean(errors[f.key])} />
            {errors[f.key] && <small className="err">{errors[f.key]}</small>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
