import { Suspense, lazy, useEffect, useRef, useState, type ChangeEvent } from "react";
import type { PlannerSettings, ScenarioName } from "@urs/engine";
import { ArrivalTable } from "./ArrivalTable";
import { CheckpointResults } from "./CheckpointResults";
import { fmtClock, fmtDuration } from "./time";
import { SettingsForm } from "./SettingsForm";
import { getSim } from "./simClient";
import type { RunOutput } from "./sim.worker";
import { clearGpx, downloadText, exportSettingsJson, importSettingsJson, loadGpx, loadSettings, saveGpx, saveSettings } from "./storage";

// MapLibre + uPlot are large; load them only once there is a result to show.
const RouteMap = lazy(() => import("./RouteMap").then((m) => ({ default: m.RouteMap })));
const ElevationChart = lazy(() => import("./ElevationChart").then((m) => ({ default: m.ElevationChart })));

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const SCENARIOS: ScenarioName[] = ["optimistic", "base", "conservative"];

export function App() {
  const [settings, setSettings] = useState<PlannerSettings>(loadSettings);
  const [gpx, setGpx] = useState<{ name: string; xml: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<RunOutput | null>(null);
  const runId = useRef(0);

  // Restore the last GPX from IndexedDB.
  useEffect(() => {
    loadGpx()
      .then((g) => {
        if (g) setGpx((cur) => cur ?? { name: g.name, xml: g.xml });
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => saveSettings(settings), [settings]);

  // Re-simulate (debounced) whenever the route or valid settings change. Latest run wins.
  useEffect(() => {
    if (!gpx) return;
    const id = ++runId.current;
    const t = setTimeout(() => {
      setBusy(true);
      getSim()
        .run(gpx.xml, settings)
        .then((res) => {
          if (id !== runId.current) return;
          setOut(res);
          setError(null);
        })
        .catch((err: unknown) => {
          if (id !== runId.current) return;
          setOut(null);
          setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (id === runId.current) setBusy(false);
        });
    }, 250);
    return () => clearTimeout(t);
  }, [gpx, settings]);

  async function onGpxFile(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setError("File terlalu besar (maks 100 MB).");
      return;
    }
    const xml = await file.text();
    setGpx({ name: file.name, xml });
    saveGpx({ name: file.name, xml, savedAt: new Date().toISOString() }).catch(() => undefined);
  }

  async function onImport(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setSettings(importSettingsJson(await file.text()));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <main>
      <header>
        <h1>Ultra Race Simulator</h1>
        <p className="hint">Semua dihitung di browser kamu. File GPX tidak di-upload ke server; tile peta diambil dari OpenFreeMap.</p>
      </header>

      <section className="row">
        <label>
          File GPX
          <input type="file" accept=".gpx,application/gpx+xml" onChange={(e) => void onGpxFile(e)} data-testid="gpx-input" />
        </label>
        {gpx && (
          <span className="hint">
            Route: {gpx.name}{" "}
            <button
              type="button"
              onClick={() => {
                setGpx(null);
                setOut(null);
                void clearGpx();
              }}
            >
              Hapus
            </button>
          </span>
        )}
      </section>

      <SettingsForm
        value={settings}
        onValidChange={setSettings}
        waypointCheckpoints={out?.waypointCheckpoints ?? []}
        skippedWaypoints={out?.skippedWaypoints ?? []}
      />
      <div className="row">
        <button type="button" onClick={() => downloadText("urs-settings.json", exportSettingsJson(settings))}>
          Export settings (JSON)
        </button>
        <label className="button">
          Import settings
          <input type="file" accept="application/json,.json" onChange={(e) => void onImport(e)} hidden />
        </label>
        <span className="hint">Default CdA/Crr itu typical value; fatigue, stop, dan sleep masih placeholder. Kalibrasi pakai `pnpm backtest`.</span>
      </div>

      {busy && <p>Menghitung…</p>}
      {error && <p className="err">Error: {error}</p>}

      {out && (
        <section data-testid="result">
          <h2>{out.name ?? gpx?.name ?? "Route"}</h2>
          <p>
            {(out.distanceM / 1000).toFixed(1)} km · ascent {Math.round(out.ascentM)} m · base power {Math.round(out.basePowerW)} W · {out.pointCount} titik
          </p>
          {out.sunAtStart && (
            <p className="hint" data-testid="sun-at-start">
              Di lokasi start: matahari terbit {fmtClock(out.sunAtStart.sunriseMs)}, terbenam {fmtClock(out.sunAtStart.sunsetMs)}
              {out.sunAtStart.polar ? ` (polar ${out.sunAtStart.polar})` : ""} — jam lokal browser.
            </p>
          )}
          <table className="num" data-testid="scenarios">
            <thead>
              <tr>
                <th>Skenario</th>
                <th>Moving</th>
                <th>Stop</th>
                <th>Tidur</th>
                <th>Riding malam</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {SCENARIOS.map((k) => {
                const s = out.scenarios[k];
                return (
                  <tr key={k}>
                    <td>{k}</td>
                    <td>{fmtDuration(s.movingTimeS)}</td>
                    <td>{fmtDuration(s.stopTimeS)}</td>
                    <td>
                      {fmtDuration(s.sleepTimeS)} ({s.sleepCount}×)
                    </td>
                    <td>{fmtDuration(s.nightMovingS)}</td>
                    <td data-testid={`total-${k}`}>
                      <b>{fmtDuration(s.totalTimeS)}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {out.warnings.length > 0 && (
            <details>
              <summary>{out.warnings.length} warning</summary>
              <ul>
                {out.warnings.slice(0, 20).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </details>
          )}
          <Suspense fallback={<p className="hint">Memuat peta &amp; grafik…</p>}>
            <RouteMap track={out.track} />
            <ElevationChart profile={out.profile} />
          </Suspense>
          <CheckpointResults checkpoints={out.checkpoints} startLocal={settings.startLocal} />
          <ArrivalTable marks={out.marks} startLocal={settings.startLocal} />
        </section>
      )}
    </main>
  );
}
