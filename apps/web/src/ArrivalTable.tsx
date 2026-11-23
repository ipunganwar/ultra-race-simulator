import { useState } from "react";
import type { DistanceMark, ScenarioName } from "@urs/engine";

interface Props {
  marks: DistanceMark[];
  /** `YYYY-MM-DDTHH:mm` local, or "" when not set. */
  startLocal: string;
}

const SCENARIOS: ScenarioName[] = ["optimistic", "base", "conservative"];

export function fmtDuration(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m === 60 ? `${h + 1}j 00m` : `${h}j ${String(m).padStart(2, "0")}m`;
}

const clock = new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export function ArrivalTable({ marks, startLocal }: Props) {
  const [every, setEvery] = useState<10 | 50>(50);
  // datetime-local strings without offset are parsed as local time by Date.
  const start = startLocal ? new Date(startLocal).getTime() : NaN;
  const hasStart = Number.isFinite(start);
  const last = marks[marks.length - 1];
  const rows = marks.filter((m) => m === last || Math.round(m.distM / 1000) % every === 0);
  const cell = (s: number): string => (hasStart ? clock.format(new Date(start + s * 1000)) : `+${fmtDuration(s)}`);

  return (
    <section>
      <h3>
        Estimasi tiba per{" "}
        <select value={every} onChange={(e) => setEvery(e.target.value === "10" ? 10 : 50)} aria-label="Interval">
          <option value="10">10 km</option>
          <option value="50">50 km</option>
        </select>
      </h3>
      {!hasStart && <p className="hint">Isi waktu start buat lihat jam tiba. Sekarang yang ditampilkan durasi sejak start.</p>}
      <table className="num" data-testid="arrivals">
        <thead>
          <tr>
            <th>Km</th>
            {SCENARIOS.map((s) => (
              <th key={s}>{s}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.distM}>
              <td>{(m.distM / 1000).toFixed(m === last ? 1 : 0)}</td>
              {SCENARIOS.map((s) => (
                <td key={s}>{cell(m.elapsedS[s])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Stop pendek disebar rata per km dan tidur disisipkan tiap N jam riding. Lokasi stop sebenarnya belum dimodelkan.</p>
    </section>
  );
}
