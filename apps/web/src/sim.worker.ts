// Runs parsing + simulation off the main thread. Engine is DOM-free, so it runs here as-is.
import * as Comlink from "comlink";
import {
  buildRoute,
  parseGpx,
  simulate,
  type RiderInput,
  type SimulationResult,
  type StrategyInput,
} from "@urs/engine";

export interface RunOutput {
  name?: string;
  pointCount: number;
  waypointCount: number;
  result: SimulationResult;
}

const api = {
  run(xml: string, rider: RiderInput, strategy: StrategyInput): RunOutput {
    const gpx = parseGpx(xml);
    const route = buildRoute(gpx.points);
    const result = simulate(route, rider, strategy);
    result.warnings.unshift(...gpx.warnings);
    const out: RunOutput = { pointCount: gpx.points.length, waypointCount: gpx.waypoints.length, result };
    if (gpx.name !== undefined) out.name = gpx.name;
    return out;
  },
};

export type SimApi = typeof api;
Comlink.expose(api);
