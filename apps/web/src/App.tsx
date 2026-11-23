import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  StrategySchema,
  defaultRoutePlan,
  mergeSettings,
  planHasContent,
  splitSettings,
  type GlobalSettings,
  type PlannerSettings,
  type RoutePlan,
} from "@urs/engine";

/** Scenario spread shown in the hero — same defaults StrategySchema applies when planner omits them. */
const SCENARIO_SPREAD = StrategySchema.parse({});
import { ArrivalTable } from "./ArrivalTable";
import { CheckpointResults } from "./CheckpointResults";
import { RouteList } from "./RouteList";
import { SCENARIOS, SCENARIO_LABELS } from "./scenarios";
import { fmtClock, fmtDuration, zoneOf } from "./time";
import { SettingsForm } from "./SettingsForm";
import { BeginnerPanel, applyPreset, matchesPreset } from "./BeginnerPanel";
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
  loadUiPrefs,
  migrateLegacyGpx,
  openRoute,
  saveGlobalSettings,
  saveUiPrefs,
  savePlan,
  takePendingPlan,
  updateRouteMeta,
  type OpenRoute,
  type RouteMeta,
  type UiPrefs,
} from "./storage";

// MapLibre + uPlot are large; load them only once there is a result to show.
const RouteMap = lazy(() => import("./RouteMap").then((m) => ({ default: m.RouteMap })));
const ElevationChart = lazy(() => import("./ElevationChart").then((m) => ({ default: m.ElevationChart })));

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_SETTINGS_BYTES = 256 * 1024;

// Engine strings that change the sleep/night model (packages/engine simulate.ts). Shown as callouts, not buried in <details>.
const START_WARNING_NIGHT = "Waktu start belum diisi: efek riding malam tidak dihitung.";
const START_WARNING_CLOCK = "Mode tidur 'jam' butuh waktu start; sementara dipakai aturan interval (tiap N jam riding).";
const MODEL_WARNING_PLANNED = "Mode tidur 'planned' tapi belum ada lokasi tidur.";
const START_WARNINGS = new Set([START_WARNING_NIGHT, START_WARNING_CLOCK]);

function splitWarnings(warnings: string[], startMissing: boolean): { promoted: string[]; rest: string[] } {
  const promoted: string[] = [];
  const rest: string[] = [];
  for (const w of warnings) {
    // The start-time callout already covers these two when start is empty.
    if (startMissing && START_WARNINGS.has(w)) continue;
    if (w === MODEL_WARNING_PLANNED || START_WARNINGS.has(w)) promoted.push(w);
    else rest.push(w);
  }
  return { promoted, rest };
}

export function App() {
  const [global, setGlobal] = useState<GlobalSettings>(loadGlobalSettings);
  const [route, setRoute] = useState<OpenRoute | null>(null);
  /** Plan edited while no route is open; becomes the plan of the next NEW route. */
  const [orphanPlan, setOrphanPlan] = useState<RoutePlan>(() => defaultRoutePlan());
  const [routes, setRoutes] = useState<RouteMeta[]>([]);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [out, setOut] = useState<RunOutput | null>(null);
  const [ui, setUi] = useState<UiPrefs>(loadUiPrefs);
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
  useEffect(() => saveUiPrefs(ui), [ui]);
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
    setReading(true);
    setError(null);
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
    } finally {
      setReading(false);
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
    if (file.size > MAX_SETTINGS_BYTES) {
      setError("File settings terlalu besar (maks 256 KB).");
      return;
    }
    try {
      const next = importSettingsJson(await file.text());
      if (!window.confirm("Ganti semua settings sekarang dengan isi file ini?")) return;
      onValidChange(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const tz = settings.timeZone;
  const startMissing = settings.startLocal === "";
  const warnings = out ? splitWarnings(out.warnings, startMissing) : { promoted: [], rest: [] };
  // "dikalibrasi" / "perkiraan kasar" comes from the engine; shown only while the settings are still the preset's.
  const confidence = ui.applied && matchesPreset(settings, ui.applied) ? applyPreset(settings, ui.applied).preset.meta.confidence : null;

  const fileInput = (
    <input
      id="route-file"
      data-testid="gpx-input"
      type="file"
      accept=".gpx,.fit,application/gpx+xml,application/vnd.ant.fit"
      onChange={(e) => void onRouteFile(e)}
      hidden
    />
  );

  const modeToggle = (
    <fieldset className="mode-toggle" data-testid="mode-toggle">
      <legend>Mode pengaturan</legend>
      {(["pemula", "lengkap"] as const).map((m) => (
        <label key={m}>
          <input type="radio" name="ui-mode" value={m} checked={ui.mode === m} onChange={() => setUi({ ...ui, mode: m })} />
          {m === "pemula" ? "Pemula" : "Lengkap"}
        </label>
      ))}
    </fieldset>
  );

  const settingsBlock = (
    <>
      {modeToggle}
      {ui.mode === "pemula" ? (
        <BeginnerPanel
          value={settings}
          onValidChange={onValidChange}
          routeName={route?.meta.name ?? null}
          applied={ui.applied}
          onApplied={(applied) => setUi({ ...ui, applied })}
        />
      ) : (
        <SettingsForm
          value={settings}
          onValidChange={onValidChange}
          routeName={route?.meta.name ?? null}
          onImportCsv={(text) => getSim().importCsv(route ? { id: route.meta.id, bytes: route.bytes } : null, text)}
          waypointCheckpoints={out?.waypointCheckpoints ?? []}
          skippedWaypoints={out?.skippedWaypoints ?? []}
          advancedExtra={
            <div className="row">
              <button type="button" onClick={() => downloadText("urs-settings.json", exportSettingsJson(settings))}>
                Export settings (JSON)
              </button>
              <label className="button">
                Import settings
                <input data-testid="settings-import" type="file" accept="application/json,.json" onChange={(e) => void onImport(e)} hidden />
              </label>
              <span className="hint">Default yang ditandai "kalibrasi" diambil dari 3 ride kamu (217/581/499 km, tanpa power meter); 3 ride itu bukti yang masih lemah, jadi semuanya tetap bisa diubah. CdA/Crr pakai typical value. Kalibrasi ulang: `pnpm calibrate`.</span>
            </div>
          }
        />
      )}
    </>
  );

  return (
    <main>
      <header>
        <h1>Ultra Race Simulator</h1>
        <p className="hint">Semua dihitung di browser kamu. File GPX/FIT tidak di-upload ke server; tile peta diambil dari OpenFreeMap.</p>
      </header>

      {fileInput}

      {!route && (
        <section className="empty" data-testid="empty-state">
          <h2>Unggah rute untuk mulai</h2>
          <p>Pilih file GPX atau FIT dari rute event kamu. Estimasi finish dan rencana pacing dihitung di browser ini; file tidak dikirim ke server.</p>
          <label className="button primary" htmlFor="route-file">
            Unggah GPX atau FIT
          </label>
        </section>
      )}

      {route && (
        <section className="row">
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
          <label className="button" htmlFor="route-file">
            Unggah rute lain
          </label>
        </section>
      )}
      {notice && (
        <p className="hint" data-testid="notice">
          {notice}
        </p>
      )}
      <RouteList routes={routes} currentId={route?.meta.id ?? null} onOpen={(id) => void onOpenRoute(id)} onDelete={(id) => void onDeleteRoute(id)} />

      {route && startMissing && (
        <div className="warn" role="status" data-testid="start-needed">
          Isi <a href="#startLocal">waktu start</a> di bagian Event supaya tidur jam dan riding malam dihitung. Tanpa itu, jam tiba ditampilkan sebagai durasi sejak start.
        </div>
      )}

      {reading && (
        <p aria-live="polite" data-testid="busy-reading">
          Membaca file…
        </p>
      )}
      {busy && (
        <p aria-live="polite" data-testid="busy-running">
          Menghitung…
        </p>
      )}
      {error && (
        <p className="err" role="alert" data-testid="error">
          {error}
        </p>
      )}

      {route ? (
        <div className={out ? "workspace has-result" : "workspace"}>
          {out && <div className="hasil-hero">{resultHero(out, route.meta.name, tz, warnings.promoted, SCENARIO_SPREAD.scenarioPowerPct, SCENARIO_SPREAD.scenarioStopPct, confidence)}</div>}
          <div className="settings-col">{settingsBlock}</div>
          {out && (
            <div className="hasil-rest">
              {warnings.rest.length > 0 && (
                <details>
                  <summary>
                    {warnings.rest.length} peringatan
                  </summary>
                  <ul>
                    {warnings.rest.slice(0, 20).map((w, i) => (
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
            </div>
          )}
        </div>
      ) : (
        settingsBlock
      )}
    </main>
  );
}

function resultHero(
  out: RunOutput,
  routeName: string | undefined,
  tz: string,
  promoted: string[],
  scenarioPowerPct: number,
  scenarioStopPct: number,
  confidence: string | null,
) {
  const base = out.scenarios.base;
  const opt = out.scenarios.optimistic;
  const cons = out.scenarios.conservative;
  return (
    <section data-testid="result">
      <h2>{out.name ?? routeName ?? "Rute"}</h2>
      <p>
        {(out.distanceM / 1000).toFixed(1)} km · tanjakan {Math.round(out.ascentM)} m · {base.avgMovingSpeedKmh.toFixed(1)} km/h rata-rata (bergerak)
      </p>
      <p className="hint">Estimasi waktu tempuh — skenario dasar</p>
      <p className="hero-time">{fmtDuration(base.totalTimeS)}</p>
      <p className="hero-range">
        Rentang {fmtDuration(opt.totalTimeS)} (optimistis) – {fmtDuration(cons.totalTimeS)} (konservatif)
      </p>
      {confidence && (
        <p>
          Dari preset Pemula:{" "}
          <span className={confidence === "dikalibrasi" ? "badge ok" : "badge rough"} data-testid="result-confidence">
            {confidence}
          </span>
        </p>
      )}
      <p className="hint">
        {`Optimistis dan konservatif menggeser daya (±${scenarioPowerPct}%) dan waktu berhenti/tidur (±${scenarioStopPct}%) dari skenario dasar. Ini bukan selang kepercayaan.`}
      </p>
      {out.sunAtStart && (
        <p className="hint" data-testid="sun-at-start">
          Di lokasi start: matahari terbit {fmtClock(out.sunAtStart.sunriseMs, tz)}, terbenam {fmtClock(out.sunAtStart.sunsetMs, tz)}
          {out.sunAtStart.polar ? ` (polar ${out.sunAtStart.polar})` : ""} — jam {zoneOf(tz)}.
        </p>
      )}
      {promoted.length > 0 && (
        <div className="warn" role="status" data-testid="model-warnings">
          <ul>
            {promoted.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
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
                <td>{SCENARIO_LABELS[k]}</td>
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
    </section>
  );
}
