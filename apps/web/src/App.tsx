import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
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
import { ArrivalTable } from "./ArrivalTable";
import { CheckpointResults } from "./CheckpointResults";
import { RouteList } from "./RouteList";
import { SettingsForm } from "./SettingsForm";
import { BeginnerPanel, type BeginnerPreview } from "./BeginnerPanel";
import { ResultSummary } from "./ResultSummary";
import { ThemeToggle } from "./components/ThemeToggle";
import type { PinnedStrategy } from "./components/StrategyCompare";
import { getSim } from "./simClient";
import { useSimulation } from "./hooks/useSimulation";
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
  type OpenRoute,
  type RouteMeta,
  type UiPrefs,
} from "./storage";

/** Scenario spread shown in the hero — same defaults StrategySchema applies when planner omits them. */
const SCENARIO_SPREAD = StrategySchema.parse({});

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
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [ioError, setIoError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ui, setUi] = useState<UiPrefs>(loadUiPrefs);
  /** Pemula live preview: the preset applied to the current settings (last VALID one; shared settings untouched). */
  const [preview, setPreview] = useState<BeginnerPreview | null>(null);
  /** True while the Pemula inputs are invalid: the shown result is the last valid preview, not the current input. */
  const [previewStale, setPreviewStale] = useState(false);
  /** Live coordinate hovered on the elevation chart, synced to the map marker. */
  const [hoverCoord, setHoverCoord] = useState<[number, number] | null>(null);
  /** Pinned strategy A for side-by-side comparison; cleared when switching routes. */
  const [pinned, setPinned] = useState<PinnedStrategy | null>(null);
  useEffect(() => {
    setPinned(null);
  }, [route?.meta.id]);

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
  const planForNew = useCallback(
    (): RoutePlan => takePendingPlan() ?? (planHasContent(orphanPlan) ? orphanPlan : defaultRoutePlan()),
    [orphanPlan],
  );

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

  const onPreview = useCallback((p: BeginnerPreview | null): void => {
    if (p === null) {
      setPreviewStale(true);
      return;
    }
    setPreviewStale(false);
    // Same content → keep the old object so the simulation effect does not run again.
    setPreview((cur) => (cur && cur.confidence === p.confidence && JSON.stringify(cur.settings) === JSON.stringify(p.settings) ? cur : p));
  }, []);

  // Pemula shows the live preview; Lengkap (and Pemula before its first preview) shows the shared settings.
  const pemula = ui.mode === "pemula";
  const simSettings = pemula && preview ? preview.settings : settings;
  const { out, outNoSleep, busy, simError, clearOutput } = useSimulation(route, simSettings, pemula, refreshRoutes);
  const error = ioError ?? simError;

  async function loadRouteFile(file: File): Promise<void> {
    if (file.size > MAX_FILE_BYTES) {
      setIoError("File terlalu besar (maks 100 MB).");
      return;
    }
    setReading(true);
    setIoError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const added = await addRoute(file.name, bytes, planForNew);
      clearOutput();
      setRoute(added);
      setNotice(added.existed ? `"${added.meta.name}" sudah tersimpan; plan-nya dibuka lagi.` : null);
      if (!added.existed) setOrphanPlan(defaultRoutePlan());
      refreshRoutes();
    } catch (err) {
      setIoError(err instanceof Error ? err.message : String(err));
    } finally {
      setReading(false);
    }
  }

  async function onRouteFile(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await loadRouteFile(file);
  }

  function onDropRoute(e: DragEvent<HTMLElement>): void {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void loadRouteFile(file);
  }

  async function onOpenRoute(id: string): Promise<void> {
    const opened = await openRoute(id);
    if (!opened) {
      setIoError("Rute tidak ditemukan di penyimpanan browser.");
      refreshRoutes();
      return;
    }
    clearOutput();
    setIoError(null);
    setNotice(null);
    setRoute(opened);
    refreshRoutes();
  }

  async function onDeleteRoute(id: string): Promise<void> {
    await deleteRoute(id);
    if (route?.meta.id === id) {
      setRoute(null);
      clearOutput();
    }
    refreshRoutes();
  }

  async function onImport(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_SETTINGS_BYTES) {
      setIoError("File settings terlalu besar (maks 256 KB).");
      return;
    }
    try {
      const next = importSettingsJson(await file.text());
      if (!window.confirm("Ganti semua settings sekarang dengan isi file ini?")) return;
      onValidChange(next);
      setIoError(null);
    } catch (err) {
      setIoError(err instanceof Error ? err.message : String(err));
    }
  }

  const tz = settings.timeZone;
  const startMissing = settings.startLocal === "";
  const warnings = out ? splitWarnings(out.warnings, startMissing) : { promoted: [], rest: [] };
  const confidence = pemula && preview ? preview.confidence : null;
  const previewStatus: "computing" | "stale" | null = !pemula ? null : previewStale ? "stale" : busy ? "computing" : null;

  const modeToggle = (
    <fieldset className="mode-toggle" data-testid="mode-toggle">
      <legend>Mode pengaturan</legend>
      <div className="segmented">
        {(["pemula", "lengkap"] as const).map((m) => (
          <label key={m} className="segmented-item">
            <input
              type="radio"
              name="ui-mode"
              value={m}
              checked={ui.mode === m}
              onChange={() => {
                if (m === "lengkap") {
                  setPreview(null);
                  setPreviewStale(false);
                }
                setUi({ ...ui, mode: m });
              }}
            />
            {m === "pemula" ? "Pemula" : "Lengkap"}
          </label>
        ))}
      </div>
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
          onPreview={onPreview}
          routeKm={out ? out.distanceM / 1000 : null}
          routeAscentM={out ? out.ascentM : null}
          previewSleepCount={out && !busy && !previewStale ? out.scenarios.base.sleepCount : null}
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
            <div className="row export-row">
              <button type="button" onClick={() => downloadText("urs-settings.json", exportSettingsJson(settings))}>
                Export settings (JSON)
              </button>
              <label className="button">
                Import settings
                <input data-testid="settings-import" type="file" accept="application/json,.json" onChange={(e) => void onImport(e)} hidden />
              </label>
              <span className="hint">
                Default yang ditandai "kalibrasi" diambil dari 3 ride kamu (217/581/499 km, tanpa power meter); 3 ride itu bukti yang masih lemah, jadi semuanya tetap bisa diubah. CdA/Crr pakai typical value. Kalibrasi ulang: `pnpm calibrate`.
              </span>
            </div>
          }
        />
      )}
    </>
  );

  return (
    <main>
      <header className="app-header">
        <div className="brand">
          <div className="brand-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 17l5-7 4 4 5-8 4 11H3z" />
            </svg>
          </div>
          <div>
            <h1>Ultra Race Simulator</h1>
            <p className="hint">Semua dihitung di browser kamu. File GPX/FIT tidak di-upload ke server; tile peta diambil dari OpenFreeMap.</p>
          </div>
        </div>
        <ThemeToggle />
      </header>

      <input
        id="route-file"
        data-testid="gpx-input"
        type="file"
        accept=".gpx,.fit,application/gpx+xml,application/vnd.ant.fit"
        onChange={(e) => void onRouteFile(e)}
        hidden
      />

      {!route && (
        <section
          className={dragging ? "empty dragging" : "empty"}
          data-testid="empty-state"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDropRoute}
        >
          <div className="empty-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
          </div>
          <h2>Unggah rute untuk mulai</h2>
          <p>Pilih file GPX atau FIT dari rute event kamu. Estimasi finish dan rencana pacing dihitung di browser ini; file tidak dikirim ke server.</p>
          <label className="button primary" htmlFor="route-file">
            Unggah GPX atau FIT
          </label>
        </section>
      )}

      {route && (
        <section className="route-bar">
          <span className="route-bar-info" data-testid="current-route">
            <span className="route-bar-label">Rute:</span>{" "}
            <strong className="route-bar-name">{route.meta.name}</strong>{" "}
            <span className="format-pill">({route.meta.format.toUpperCase()})</span>{" "}
            <button
              type="button"
              className="btn-subtle"
              onClick={() => {
                setRoute(null);
                clearOutput();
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
        <p className="notice-banner" data-testid="notice">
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
        <p className="status-pill" aria-live="polite" data-testid="busy-reading">
          Membaca file…
        </p>
      )}
      {busy && (
        <p className="status-pill" aria-live="polite" data-testid="busy-running">
          Menghitung…
        </p>
      )}
      {error && (
        <p className="err err-banner" role="alert" data-testid="error">
          {error}
        </p>
      )}

      {/* Always the same wrapper, so loading a route never remounts the settings (unapplied Pemula choices survive). */}
      {(() => {
        const hasilRest =
          route && out ? (
            <div className={pemula ? "hasil-rest hasil-rest-below" : "hasil-rest"}>
              {warnings.rest.length > 0 && (
                <details className="card-details">
                  <summary>{warnings.rest.length} peringatan</summary>
                  <ul>
                    {warnings.rest.slice(0, 20).map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </details>
              )}
              <Suspense fallback={<p className="hint card-loading">Memuat peta &amp; grafik…</p>}>
                <RouteMap track={out.track} hoverCoord={hoverCoord} checkpointPins={out.checkpointPins} sleeps={out.sleeps} />
                <ElevationChart profile={out.profile} onHoverCoord={setHoverCoord} checkpointPins={out.checkpointPins} sleeps={out.sleeps} />
              </Suspense>
              <CheckpointResults checkpoints={out.checkpoints} startLocal={settings.startLocal} timeZone={tz} />
              <ArrivalTable marks={out.marks} startLocal={settings.startLocal} timeZone={tz} />
            </div>
          ) : null;

        return (
          <>
            <div className={["workspace", route && out ? "has-result" : "", pemula ? "pemula" : ""].filter(Boolean).join(" ")}>
              {route && out && (
                <div className="hasil-hero">
                  <ResultSummary
                    out={out}
                    routeName={route.meta.name}
                    startLocal={settings.startLocal}
                    timeZone={tz}
                    promoted={warnings.promoted}
                    scenarioPowerPct={SCENARIO_SPREAD.scenarioPowerPct}
                    scenarioStopPct={SCENARIO_SPREAD.scenarioStopPct}
                    confidence={confidence}
                    pemula={pemula}
                    previewStatus={previewStatus}
                    noSleep={outNoSleep}
                    pinned={pinned}
                    onPin={() => {
                      const sleepTag =
                        simSettings.sleepMode === "none"
                          ? "tanpa tidur"
                          : out.scenarios.base.sleepCount > 0
                            ? `${out.scenarios.base.sleepCount}× tidur`
                            : "tanpa tidur";
                      setPinned({
                        label: `${simSettings.flatSpeedKmh} km/j · ${sleepTag}`,
                        base: out.scenarios.base,
                      });
                    }}
                    onUnpin={() => setPinned(null)}
                  />
                </div>
              )}
              <div className="settings-col">{settingsBlock}</div>
              {!pemula && hasilRest}
            </div>
            {pemula && hasilRest}
          </>
        );
      })()}
    </main>
  );
}
