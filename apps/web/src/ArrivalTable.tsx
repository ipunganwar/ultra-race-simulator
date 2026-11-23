import { useState } from "react";
import type { DistanceMark, ScenarioName } from "@urs/engine";
import { makeWhen, startMs, zoneOf } from "./time";

interface Props {
  marks: DistanceMark[];
  /** `YYYY-MM-DDTHH:mm` local, or "" when not set. */
  startLocal: string;
  timeZone: string;
}

const SCENARIOS: ScenarioName[] = ["optimistic", "base", "conservative"];

export function ArrivalTable({ marks, startLocal, timeZone }: Props) {
  const [every, setEvery] = useState<10 | 50>(50);
  const hasStart = Number.isFinite(startMs(startLocal, timeZone));
  const when = makeWhen(startLocal, timeZone);
  const last = marks[marks.length - 1];
  const rows = marks.filter((m) => m === last || Math.round(m.distM / 1000) % every === 0);

  return (
    <section>
      <h3>
        Estimasi tiba per{" "}
        <select value={every} onChange={(e) => setEvery(e.target.value === "10" ? 10 : 50)} aria-label="Interval tabel tiba">
          <option value="10">10 km</option>
          <option value="50">50 km</option>
        </select>{" "}
        <small className="hint" data-testid="arrivals-tz">({zoneOf(timeZone)})</small>
      </h3>
      {!hasStart && <p className="hint">Isi waktu start buat lihat jam tiba dan efek malam. Sekarang yang ditampilkan durasi sejak start.</p>}
      <table className="num" data-testid="arrivals">
        <thead>
          <tr>
            <th>Km</th>
            {SCENARIOS.map((s) => (
              <th key={s}>{s}</th>
            ))}
            <th>Gelap?</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.distM} className={m.night ? "night" : undefined}>
              <td>{(m.distM / 1000).toFixed(m === last ? 1 : 0)}</td>
              {SCENARIOS.map((s) => (
                <td key={s}>{when(m.elapsedS[s])}</td>
              ))}
              <td>{m.night ? "malam" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Stop pendek disebar rata per km. Tidur dan stop checkpoint disisipkan di km-nya. "Gelap" mengikuti skenario base.</p>
    </section>
  );
}
