import { useState, type ChangeEvent } from "react";
import { fmtCsvIssue, type CsvImportResult } from "@urs/engine";
import type { WaypointCheckpoint } from "../sim.worker";
import { newDraftId, type CpDraft } from "./settingsDraft";

interface CheckpointEditorProps {
  checkpoints: CpDraft[];
  plannedOn: boolean;
  waypointCheckpoints: WaypointCheckpoint[];
  skippedWaypoints: { name: string; offsetM: number }[];
  onImportCsv: (text: string) => Promise<CsvImportResult>;
  onChange: (next: CpDraft[]) => void;
  errors: Partial<Record<string, string>>;
  otherErrors: string[];
}

export function CheckpointEditor({
  checkpoints,
  plannedOn,
  waypointCheckpoints,
  skippedWaypoints,
  onImportCsv,
  onChange,
  errors,
  otherErrors,
}: CheckpointEditorProps) {
  const [csvMsg, setCsvMsg] = useState<{ ok?: string; errors?: string[]; warnings?: string[] } | null>(null);

  const err = (path: string) => errors[path] && <small className="err">{errors[path]}</small>;

  const setCp = (i: number, patch: Partial<CpDraft>): void => {
    onChange(checkpoints.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  };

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
    if (checkpoints.length > 0 && !window.confirm(`Ganti ${checkpoints.length} checkpoint yang ada dengan ${res.checkpoints.length} dari CSV?`)) return;
    onChange(
      res.checkpoints.map((c) => ({
        id: newDraftId("csv"),
        name: c.name,
        km: String(c.km),
        stopMin: String(c.stopMin),
        sleepMin: String(c.sleepMin),
        cutoffKind: c.cutoffKind,
        cutoffElapsedH: c.cutoffElapsedH === undefined ? "" : String(c.cutoffElapsedH),
        cutoffLocal: c.cutoffLocal ?? "",
      })),
    );
    setCsvMsg({ ok: `${res.checkpoints.length} checkpoint diimpor dari ${file.name}.`, warnings });
  }

  return (
    <fieldset className="settings" aria-label="Checkpoint">
      <legend>Checkpoint</legend>
      <div className="row">
        {waypointCheckpoints.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (
                checkpoints.length > 0 &&
                !window.confirm(`Ganti ${checkpoints.length} checkpoint yang ada dengan ${waypointCheckpoints.length} dari waypoint?`)
              )
                return;
              onChange(
                waypointCheckpoints.map((w) => ({
                  id: newDraftId("wpt"),
                  name: w.name,
                  km: String(w.km),
                  stopMin: "0",
                  sleepMin: "0",
                  cutoffKind: "none",
                  cutoffElapsedH: "",
                  cutoffLocal: "",
                })),
              );
            }}
          >
            Ambil dari waypoint GPX/FIT ({waypointCheckpoints.length})
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            onChange([
              ...checkpoints,
              {
                id: newDraftId("cp"),
                name: `CP ${checkpoints.length + 1}`,
                km: "",
                stopMin: "0",
                sleepMin: "0",
                cutoffKind: "none",
                cutoffElapsedH: "",
                cutoffLocal: "",
              },
            ])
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

      {checkpoints.length > 0 && (
        <div className="table-scroll">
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
              {checkpoints.map((c, i) => (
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
                    <input
                      type="number"
                      name="cp-sleep"
                      value={c.sleepMin}
                      onChange={(e) => setCp(i, { sleepMin: e.target.value })}
                      disabled={!plannedOn}
                      title={plannedOn ? "" : "Aktif di mode tidur 'planned' / 'keduanya'"}
                    />
                    {err(`checkpoints.${i}.sleepMin`)}
                  </td>
                  <td className="cp-cutoff-cell">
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
                    <button type="button" className="btn-ghost-danger" onClick={() => onChange(checkpoints.filter((_, j) => j !== i))}>
                      Hapus
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {otherErrors.map((k) => (
        <small key={k} className="err">
          {errors[k]}
        </small>
      ))}
      <p className="hint">
        Checkpoint, tidur terencana, start dan time zone disimpan per rute; data rider berlaku untuk semua rute. Format CSV: lihat README. Stop di checkpoint ikut dihitung ke jatah stop pendek; total stop = max(jatah, total stop checkpoint).
      </p>
    </fieldset>
  );
}
