import { newDraftId, type SleepDraft } from "./settingsDraft";

interface PlannedSleepsEditorProps {
  sleeps: SleepDraft[];
  errors: Partial<Record<string, string>>;
  onChange: (next: SleepDraft[]) => void;
}

export function PlannedSleepsEditor({ sleeps, errors, onChange }: PlannedSleepsEditorProps) {
  const err = (path: string) => errors[path] && <small className="err">{errors[path]}</small>;

  const setSleep = (i: number, patch: Partial<SleepDraft>): void => {
    onChange(sleeps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  };

  return (
    <div className="sub">
      <div className="sub-header">
        <strong>Tidur terencana</strong> <small className="hint">· atau isi kolom "Tidur" di checkpoint</small>
      </div>
      {sleeps.map((p, i) => (
        <div className="row sleep-row" key={p.key} data-testid="sleep-row">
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
          <button type="button" className="btn-ghost-danger" onClick={() => onChange(sleeps.filter((_, j) => j !== i))}>
            Hapus
          </button>
        </div>
      ))}
      <div>
        <button type="button" onClick={() => onChange([...sleeps, { key: newDraftId("sl"), km: "", durationMin: "90" }])}>
          + Tidur
        </button>
      </div>
    </div>
  );
}
