import { useState, type ChangeEvent } from "react";
import type { ScenarioName, SegmentResult } from "@urs/engine";
import { getSim } from "./simClient";
import type { RunOutput } from "./sim.worker";

const MAX_FILE_BYTES = 100 * 1024 * 1024;

function fmtDuration(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return `${h} j ${String(m).padStart(2, "0")} m`;
}

/** Aggregate fine segments into fixed-length blocks for a readable pacing table. */
function blocks(segments: SegmentResult[], blockM: number) {
  const out: { fromKm: number; toKm: number; avgGrade: number; avgPowerW: number; speedKmh: number; timeS: number }[] = [];
  let cur: SegmentResult[] = [];
  const flush = (): void => {
    const first = cur[0];
    const last = cur[cur.length - 1];
    if (!first || !last) return;
    const len = last.endM - first.startM;
    const t = cur.reduce((a, s) => a + s.timeS, 0);
    out.push({
      fromKm: first.startM / 1000,
      toKm: last.endM / 1000,
      avgGrade: cur.reduce((a, s) => a + s.gradePct * (s.endM - s.startM), 0) / len,
      avgPowerW: cur.reduce((a, s) => a + s.powerW * s.timeS, 0) / t,
      speedKmh: (len / t) * 3.6,
      timeS: t,
    });
    cur = [];
  };
  for (const s of segments) {
    cur.push(s);
    if (s.endM - (cur[0]?.startM ?? 0) >= blockM) flush();
  }
  flush();
  return out;
}

const SCENARIOS: ScenarioName[] = ["optimistic", "base", "conservative"];

export function App() {
  const [massKg, setMassKg] = useState("85");
  const [powerW, setPowerW] = useState("150");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<RunOutput | null>(null);

  async function onFile(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setOut(null);
    if (file.size > MAX_FILE_BYTES) {
      setError("File terlalu besar (maks 100 MB).");
      return;
    }
    setBusy(true);
    try {
      const xml = await file.text();
      const res = await getSim().run(xml, { massKg: Number(massKg), basePowerW: Number(powerW) }, {});
      setOut(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 880, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Ultra Race Simulator</h1>
      <p>Upload GPX → estimasi finish time + pacing. Semua dihitung di browser kamu; file tidak di-upload ke server.</p>

      <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "end" }}>
        <label>
          Massa total (kg)
          <br />
          <input type="number" value={massKg} onChange={(e) => setMassKg(e.target.value)} />
        </label>
        <label>
          Base power (W)
          <br />
          <input type="number" value={powerW} onChange={(e) => setPowerW(e.target.value)} />
        </label>
        <label>
          File GPX
          <br />
          <input type="file" accept=".gpx,application/gpx+xml" onChange={(e) => void onFile(e)} disabled={busy} />
        </label>
      </div>
      <p style={{ fontSize: 12, opacity: 0.7 }}>
        Parameter lain (CdA, Crr, fatigue, stop, sleep) masih pakai default placeholder dari engine — wajib dikalibrasi.
      </p>

      {busy && <p>Menghitung…</p>}
      {error && <p style={{ color: "crimson" }}>Error: {error}</p>}

      {out && (
        <section>
          <h2>{out.name ?? "Route"}</h2>
          <p>
            {(out.result.distanceM / 1000).toFixed(1)} km · ascent {Math.round(out.result.ascentM)} m · {out.pointCount} titik
            · {out.waypointCount} waypoint
          </p>
          <table cellPadding={6}>
            <thead>
              <tr>
                <th align="left">Skenario</th>
                <th align="right">Moving</th>
                <th align="right">Stop</th>
                <th align="right">Sleep</th>
                <th align="right">Total</th>
              </tr>
            </thead>
            <tbody>
              {SCENARIOS.map((k) => {
                const s = out.result.scenarios[k];
                return (
                  <tr key={k}>
                    <td>{k}</td>
                    <td align="right">{fmtDuration(s.movingTimeS)}</td>
                    <td align="right">{fmtDuration(s.stopTimeS)}</td>
                    <td align="right">
                      {fmtDuration(s.sleepTimeS)} ({s.sleepCount}×)
                    </td>
                    <td align="right">
                      <b>{fmtDuration(s.totalTimeS)}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {out.result.warnings.length > 0 && (
            <ul>
              {out.result.warnings.slice(0, 10).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}

          <h3>Pacing per 10 km (skenario base)</h3>
          <table cellPadding={4}>
            <thead>
              <tr>
                <th align="left">Km</th>
                <th align="right">Grade</th>
                <th align="right">Power</th>
                <th align="right">Speed</th>
                <th align="right">Waktu</th>
              </tr>
            </thead>
            <tbody>
              {blocks(out.result.segments, 10_000).map((b) => (
                <tr key={b.fromKm}>
                  <td>
                    {b.fromKm.toFixed(0)}–{b.toKm.toFixed(0)}
                  </td>
                  <td align="right">{b.avgGrade.toFixed(1)}%</td>
                  <td align="right">{Math.round(b.avgPowerW)} W</td>
                  <td align="right">{b.speedKmh.toFixed(1)} km/h</td>
                  <td align="right">{fmtDuration(b.timeS)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
