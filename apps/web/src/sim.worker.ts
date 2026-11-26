// Runs parsing + simulation off the main thread. Engine is DOM-free, so it runs here as-is.
import * as Comlink from "comlink";
import {
  PlannerSettingsSchema,
  basePowerFromSettings,
  buildRoute,
  importCheckpointCsv,
  parseRouteFile,
  simulate,
  snapWaypointsToRoute,
  toSimulationInputs,
  type CheckpointResult,
  type CsvImportResult,
  type CutoffStatus,
  type RouteFormat,
  type DistanceMark,
  type PlannerSettingsInput,
  type Route,
  type ScenarioName,
  type ScenarioResult,
  type SleepEvent,
  type SunTimes,
} from "@urs/engine";

export interface CheckpointPin {
  id: string;
  name: string;
  km: number;
  coord: [number, number];
  status: CutoffStatus;
}

export interface Profile {
  km: number[];
  ele: number[];
  speedKmh: number[];
  powerW: number[];
  night: boolean[];
  lon: number[];
  lat: number[];
}

export interface WaypointCheckpoint {
  name: string;
  km: number;
  offsetM: number;
}

export interface RouteSource {
  /** Stable route id (hash of the bytes). */
  id: string;
  bytes: Uint8Array;
}

export interface RunOutput {
  name?: string;
  format: RouteFormat;
  pointCount: number;
  distanceM: number;
  ascentM: number;
  basePowerW: number;
  scenarios: Record<ScenarioName, ScenarioResult>;
  marks: DistanceMark[];
  checkpoints: CheckpointResult[];
  /** Checkpoint coordinates + base cutoff status for map & chart markers. */
  checkpointPins: CheckpointPin[];
  /** Base-scenario sleep events with route position & timing. */
  sleeps: SleepEvent[];
  sunAtStart?: SunTimes;
  /** GPX waypoints snapped to the route — offered to the user as checkpoints. */
  waypointCheckpoints: WaypointCheckpoint[];
  skippedWaypoints: { name: string; offsetM: number }[];
  warnings: string[];
  /** Route line as [lon, lat] pairs, downsampled for the map. */
  track: [number, number][];
  /** Downsampled per-segment profile for the chart (base scenario). */
  profile: Profile;
}

const MAX_CHART_POINTS = 3000;
const MAX_TRACK_POINTS = 5000;

interface Cached {
  id: string;
  format: RouteFormat;
  route: Route;
  name?: string;
  pointCount: number;
  warnings: string[];
  waypointCheckpoints: WaypointCheckpoint[];
  skippedWaypoints: { name: string; offsetM: number }[];
}
// Cache the parsed route: settings change far more often than the GPX.
let cache: Cached | null = null;

function routeFor(src: RouteSource): Cached {
  if (cache?.id === src.id) return cache;
  const gpx = parseRouteFile(src.bytes);
  const route = buildRoute(gpx.points);
  const snap = snapWaypointsToRoute(route, gpx.waypoints);
  const next: Cached = {
    id: src.id,
    format: gpx.format,
    route,
    pointCount: gpx.points.length,
    warnings: [...gpx.warnings],
    waypointCheckpoints: snap.snapped.map((s) => ({ name: s.name, km: Math.round(s.distM / 100) / 10, offsetM: s.offsetM })),
    skippedWaypoints: snap.skipped,
  };
  if (gpx.name !== undefined) next.name = gpx.name;
  cache = next;
  return next;
}

const api = {
  /** Parse + place checkpoints from CSV text; lat/lon rows need the route. */
  importCsv(src: RouteSource | null, text: string): CsvImportResult {
    return importCheckpointCsv(text, src ? routeFor(src).route : null);
  },

  run(src: RouteSource, settingsInput: PlannerSettingsInput): RunOutput {
    const settings = PlannerSettingsSchema.parse(settingsInput);
    const c = routeFor(src);
    const { rider, strategy, warnings } = toSimulationInputs(settings);
    const sim = simulate(c.route, rider, strategy, { markEveryM: 10_000 });

    const segs = sim.segments;
    const chartStep = Math.max(1, Math.ceil(segs.length / MAX_CHART_POINTS));
    const profile: Profile = { km: [], ele: [], speedKmh: [], powerW: [], night: [], lon: [], lat: [] };
    for (let i = 0; i < segs.length; i += chartStep) {
      const s = segs[i];
      if (!s) continue;
      profile.km.push(s.startM / 1000);
      profile.ele.push(s.eleM);
      profile.speedKmh.push(s.speedKmh);
      profile.powerW.push(s.powerW);
      profile.night.push(s.night);
      profile.lon.push(s.lon);
      profile.lat.push(s.lat);
    }
    const trackStep = Math.max(1, Math.ceil(segs.length / MAX_TRACK_POINTS));
    const track: [number, number][] = [];
    for (let i = 0; i < segs.length; i += trackStep) {
      const s = segs[i];
      if (s) track.push([s.lon, s.lat]);
    }
    if (c.route.endLat !== undefined && c.route.endLon !== undefined) track.push([c.route.endLon, c.route.endLat]);

    const checkpointPins: CheckpointPin[] = sim.checkpoints
      .map((cp): CheckpointPin | null => {
        const seg = segs.find((s) => s.endM >= cp.distM) ?? segs[segs.length - 1];
        if (!seg) return null;
        return {
          id: cp.id,
          name: cp.name,
          km: Math.round(cp.distM / 100) / 10,
          coord: [seg.lon, seg.lat],
          status: cp.status.base,
        };
      })
      .filter((p): p is CheckpointPin => p !== null);

    const out: RunOutput = {
      format: c.format,
      pointCount: c.pointCount,
      distanceM: sim.distanceM,
      ascentM: sim.ascentM,
      basePowerW: basePowerFromSettings(settings),
      scenarios: sim.scenarios,
      marks: sim.marks,
      checkpoints: sim.checkpoints,
      checkpointPins,
      sleeps: sim.sleeps,
      waypointCheckpoints: c.waypointCheckpoints,
      skippedWaypoints: c.skippedWaypoints,
      warnings: [...c.warnings, ...warnings, ...sim.warnings],
      track,
      profile,
    };
    if (sim.sunAtStart) out.sunAtStart = sim.sunAtStart;
    if (c.name !== undefined) out.name = c.name;
    return out;
  },
};

export type SimApi = typeof api;
Comlink.expose(api);
