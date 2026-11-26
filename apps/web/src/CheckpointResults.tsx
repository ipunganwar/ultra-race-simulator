import type { CheckpointResult, CutoffStatus } from "@urs/engine";
import { SCENARIOS, SCENARIO_LABELS } from "./scenarios";
import { fmtDuration, makeWhen } from "./time";

const STATUS_LABEL: Record<CutoffStatus, string> = { none: "", ok: "OK", tight: "tipis", miss: "telat" };

interface Props {
  checkpoints: CheckpointResult[];
  startLocal: string;
  timeZone: string;
}

export function CheckpointResults({ checkpoints, startLocal, timeZone }: Props) {
  if (checkpoints.length === 0) return null;
  const when = makeWhen(startLocal, timeZone);
  const risks = checkpoints
    .map((c) => ({
      c,
      bad: SCENARIOS.filter((s) => c.status[s] === "miss" || c.status[s] === "tight"),
    }))
    .filter((r) => r.bad.length > 0);

  return (
    <section className="card">
      <div className="card-head">
        <h3>Checkpoint</h3>
      </div>
      {risks.length > 0 && (
        <div className="warn" role="alert" data-testid="cutoff-warning">
          <strong>Cutoff berisiko</strong>
          <ul>
            {risks.map(({ c, bad }) => (
              <li key={c.id}>
                {c.name} (km {(c.distM / 1000).toFixed(1)}):{" "}
                {bad
                  .map((s) => {
                    const slack = c.slackS?.[s] ?? NaN;
                    const label = SCENARIO_LABELS[s];
                    return c.status[s] === "miss" ? `${label} telat ${fmtDuration(-slack)}` : `${label} tipis (sisa ${fmtDuration(slack)})`;
                  })
                  .join(", ")}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="table-scroll">
        <table className="num" data-testid="checkpoint-results">
          <thead>
            <tr>
              <th>Checkpoint</th>
              <th>Km</th>
              {SCENARIOS.map((s) => (
                <th key={s}>Tiba {SCENARIO_LABELS[s]}</th>
              ))}
              <th>Cutoff</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {checkpoints.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td>{(c.distM / 1000).toFixed(1)}</td>
                {SCENARIOS.map((s) => (
                  <td key={s} className={`st-${c.status[s]}`}>
                    {when(c.arrivalS[s])}
                  </td>
                ))}
                <td>{c.cutoffElapsedS === undefined ? "-" : when(c.cutoffElapsedS)}</td>
                <td>
                  {c.cutoffElapsedS === undefined
                    ? "-"
                    : SCENARIOS.map((s) => `${SCENARIO_LABELS[s]}:${STATUS_LABEL[c.status[s]]}`).join(" ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">Status per skenario ({SCENARIOS.map((s) => SCENARIO_LABELS[s]).join(" / ")}). "Tipis" = sisa waktu di bawah margin cutoff.</p>
    </section>
  );
}
