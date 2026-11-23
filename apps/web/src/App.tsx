import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  defaultRoutePlan,
  mergeSettings,
  planHasContent,
  splitSettings,
  type GlobalSettings,
  type PlannerSettings,
  type RoutePlan,
  type ScenarioName,
} from "@urs/engine";
import { ArrivalTable } from "./ArrivalTable";
import { CheckpointResults } from "./CheckpointResults";
import { RouteList } from "./RouteList";
import { fmtClock, fmtDuration, zoneOf } from "./time";
import { SettingsForm } from "./SettingsForm";
import { getSim } from "./simClient";
import type { RunOutput } from "./sim.worker";
import {
  addRoute,
  clearLastRoute,
  deleteRoute,
  downloadText,
  exportSettingsJson,
  importSettingsJson,
  lastRouteId,
  listRoutes,
  loadGlobalSettings,
  migrateLegacyGpx,
  openRoute,
  saveGlobalSettings,
  savePlan,
  takePendingPlan,
  updateRouteMeta,
  type OpenRoute,
  type RouteMeta,
} from "./storage";

// MapLibre + uPlot are large; load them only once there is a result to show.
const RouteMap = lazy(() => import("./RouteMap").then((m) => ({ default: m.RouteMap })));
const ElevationChart = lazy(() => import("./ElevationChart").then((m) => ({ default: m.ElevationChart })));

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const SCENARIOS: ScenarioName[] = ["optimistic", "base", "conservative"];

export function App() {
  const [global, setGlobal] = useState<GlobalSettings>(loadGlobalSettings);
  const [route, setRoute] = useState<OpenRoute | null>(null);
  /** Plan edited while no route is open; becomes the plan of the next NEW route. */
  const [orphanPlan, setOrphanPlan] = useState<RoutePlan>(() => defaultRoutePlan());
  const [routes, setRoutes] = useState<RouteMeta[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [out, setOut] = useState<RunOutput | null>(null);
  const runId = useRef(0);

  const plan = route?.plan ?? orphanPlan;
  // One stable merged object per (global, plan) pair: the form resets its draft only when this identity
  // changes, so edits coming FROM the form must reuse the object it produced (see onValidChange).
  const merged = useRef<{ global: GlobalSettings; plan: RoutePlan; settings: PlannerSettings } | null>(null);
  if (!merged.current || merged.current.global !== global || merged.current.plan !== plan) {
    merged.current = { global, plan, settings: mergeSettings(global, plan) };
  }
  const settings = merged.current.settings;

  const refreshRoutes = useCallback(() => {
    listRoutes().then(setRoutes).catch(() => undefined);
  }, []);

  /** Plan for a newly added route: leftover v1 plan, else what was typed before any route, else defaults. */
  const planForNew = useCallback((): RoutePlan => takePendingPlan() ?? (planHasContent(orphanPlan) ? orphanPlan : defaultRoutePlan()), [orphanPlan]);

  // Startup: migrate v1 GPX if present, then reopen the last route.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const migrated = await migrateLegacyGpx(() => takePendingPlan() ?? defaultRoutePlan());
      const id = migrated ?? (await lastRouteId());
      const opened = id ? await openRoute(id) : null;
      if (cancelled) return;
      if (migrated) setNotice("Data versi lama dipindah: GPX terakhir sekarang jadi rute tersimpan, lengkap dengan checkpoint-nya.");
      if (opened) setRoute((cur) => cur ?? opened);
      refreshRoutes();
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshRoutes]);

  useEffect(() => saveGlobalSettings(global), [global]);
  useEffect(() => {
    if (route) savePlan(route.meta.id, route.plan).catch(() => undefined);
  }, [route]);

  function onValidChange(s: PlannerSettings): void {
    const { global: g, plan: p } = splitSettings(s);
    merged.current = { global: g, plan: p, settings: s };
    setGlobal(g);
    if (route) setRoute({ ...route, plan: p });
    else setOrphanPlan(p);
  }

  // Re-simulate (debounced) whenever the route or valid settings change. Latest run wins.
  useEffect(() => {
    if (!route) return;
    const id = ++runId.current;
    const src = { id: route.meta.id, bytes: route.bytes };
    const t = setTimeout(() => {
      setBusy(true);
      getSim()
        .run(src, settings)
        .then((res) => {
          if (id !== runId.current) return;
          setOut(res);
          setError(null);
          const km = Math.round(res.distanceM / 100) / 10;
          if (route.meta.distanceKm !== km) {
            void updateRouteMeta({ ...route.meta, distanceKm: km }).then(refreshRoutes);
          }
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
  }, [route, settings, refreshRoutes]);

  async function onRouteFile(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setError("File terlalu besar (maks 100 MB).");
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const added = await addRoute(file.name, bytes, planForNew);
      setOut(null);
      setRoute(added);
      setNotice(added.existed ? `"${added.meta.name}" sudah tersimpan; plan-nya dibuka lagi.` : null);
      if (!added.existed) setOrphanPlan(defaultRoutePlan());
      refreshRoutes();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onOpenRoute(id: string): Promise<void> {
    const opened = await openRoute(id);
    if (!opened) {
      setError("Rute tidak ditemukan di penyimpanan browser.");
      refreshRoutes();
      return;
    }
    setOut(null);
    setNotice(null);
    setRoute(opened);
    refreshRoutes();
  }

  async function onDeleteRoute(id: string): Promise<void> {
    await deleteRoute(id);
    if (route?.meta.id === id) {
      setRoute(null);
      setOut(null);
    }
    refreshRoutes();
  }

  async function onImport(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      onValidChange(importSettingsJson(await file.text()));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const tz = settings.timeZone;

  return (
    <main>
      <header>
        <h1>Ultra Race Simulator</h1>
        <p className="hint">Semua dihitung di browser kamu. File GPX/FIT tidak di-upload ke server; tile peta diambil dari OpenFreeMap.</p>
      </header>

      <section className="row">
        <label>
          File rute (GPX / FIT)
          <input type="file" accept=".gpx,.fit,application/gpx+xml,application/vnd.ant.fit" onChange={(e) => void onRouteFile(e)} data-testid="gpx-input" />
        </label>
        {route && (
          <span className="hint" data-testid="current-route">
            Rute: {route.meta.name} ({route.meta.format.toUpperCase()}){" "}
            <button
              type="button"
              onClick={() => {
                setRoute(null);
                setOut(null);
                void clearLastRoute();
              }}
            >
              Tutup
            </button>
          </span>
        )}
      </section>
      {notice && (
        <p className="hint" data-testid="notice">
          {notice}
        </p>
      )}
      <RouteList routes={routes} currentId={route?.meta.id ?? null} onOpen={(id) => void onOpenRoute(id)} onDelete={(id) => void onDeleteRoute(id)} />

      <SettingsForm
        value={settings}
        onValidChange={onValidChange}
        routeName={route?.meta.name ?? null}
        onImportCsv={(text) => getSim().importCsv(route ? { id: route.meta.id, bytes: route.bytes } : null, text)}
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
        <span className="hint">Default yang ditandai "kalibrasi" diambil dari 3 ride kamu (217/581/499 km, tanpa power meter); 3 ride itu bukti yang masih lemah, jadi semuanya tetap bisa diubah. CdA/Crr pakai typical value. Kalibrasi ulang: `pnpm calibrate`.</span>
      </div>

      {busy && <p>Menghitung…</p>}
      {error && <p className="err">Error: {error}</p>}

      {out && (
        <section data-testid="result">
          <h2>{out.name ?? route?.meta.name ?? "Route"}</h2>
          <p>
            {(out.distanceM / 1000).toFixed(1)} km · ascent {Math.round(out.ascentM)} m · base power {Math.round(out.basePowerW)} W · {out.pointCount} titik
          </p>
          {out.sunAtStart && (
            <p className="hint" data-testid="sun-at-start">
              Di lokasi start: matahari terbit {fmtClock(out.sunAtStart.sunriseMs, tz)}, terbenam {fmtClock(out.sunAtStart.sunsetMs, tz)}
              {out.sunAtStart.polar ? ` (polar ${out.sunAtStart.polar})` : ""} — jam {zoneOf(tz)}.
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
          <CheckpointResults checkpoints={out.checkpoints} startLocal={settings.startLocal} timeZone={tz} />
          <ArrivalTable marks={out.marks} startLocal={settings.startLocal} timeZone={tz} />
        </section>
      )}
    </main>
  );
}
