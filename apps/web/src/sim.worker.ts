// Runs parsing + simulation off the main thread. Engine is DOM-free, so it runs here as-is.
import * as Comlink from "comlink";
import {
  PlannerSettingsSchema,
  basePowerFromSettings,
  buildRoute,
  parseGpx,
  simulate,
  toSimulationInputs,
  type DistanceMark,
  type PlannerSettingsInput,
  type Route,
  type ScenarioName,
  type ScenarioResult,
} from "@urs/engine";

export interface Profile {
  km: number[];
  ele: number[];
  speedKmh: number[];
  powerW: number[];
}

export interface RunOutput {
  name?: string;
  pointCount: number;
  waypointCount: number;
  distanceM: number;
  ascentM: number;
  basePowerW: number;
  scenarios: Record<ScenarioName, ScenarioResult>;
  marks: DistanceMark[];
  warnings: string[];
  /** Route line as [lon, lat] pairs, downsampled for the map. */
  track: [number, number][];
  /** Downsampled per-segment profile for the chart (base scenario). */
  profile: Profile;
}

const MAX_CHART_POINTS = 3000;
const MAX_TRACK_POINTS = 5000;

// Cache the parsed route: settings change far more often than the GPX.
let cache: { xml: string; route: Route; name?: string; pointCount: number; waypointCount: number; warnings: string[] } | null =
  null;

function routeFor(xml: string) {
  if (cache?.xml === xml) return cache;
  const gpx = parseGpx(xml);
  const route = buildRoute(gpx.points);
  cache = {
    xml,
    route,
    pointCount: gpx.points.length,
    waypointCount: gpx.waypoints.length,
    warnings: [...gpx.warnings, ...route.warnings],
  };
  if (gpx.name !== undefined) cache.name = gpx.name;
  return cache;
}

const api = {
  run(xml: string, settingsInput: PlannerSettingsInput): RunOutput {
    const settings = PlannerSettingsSchema.parse(settingsInput);
    const c = routeFor(xml);
    const { rider, strategy } = toSimulationInputs(settings);
    const sim = simulate(c.route, rider, strategy, { markEveryM: 10_000 });

    const segs = sim.segments;
    const chartStep = Math.max(1, Math.ceil(segs.length / MAX_CHART_POINTS));
    const profile: Profile = { km: [], ele: [], speedKmh: [], powerW: [] };
    for (let i = 0; i < segs.length; i += chartStep) {
      const s = segs[i];
      if (!s) continue;
      profile.km.push(s.startM / 1000);
      profile.ele.push(s.eleM);
      profile.speedKmh.push(s.speedKmh);
      profile.powerW.push(s.powerW);
    }
    const trackStep = Math.max(1, Math.ceil(segs.length / MAX_TRACK_POINTS));
    const track: [number, number][] = [];
    for (let i = 0; i < segs.length; i += trackStep) {
      const s = segs[i];
      if (s) track.push([s.lon, s.lat]);
    }
    const last = segs[segs.length - 1];
    if (last) track.push([last.lon, last.lat]);

    const out: RunOutput = {
      pointCount: c.pointCount,
      waypointCount: c.waypointCount,
      distanceM: sim.distanceM,
      ascentM: sim.ascentM,
      basePowerW: basePowerFromSettings(settings),
      scenarios: sim.scenarios,
      marks: sim.marks,
      warnings: c.warnings,
      track,
      profile,
    };
    if (c.name !== undefined) out.name = c.name;
    return out;
  },
};

export type SimApi = typeof api;
Comlink.expose(api);
