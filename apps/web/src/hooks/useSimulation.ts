import { useCallback, useEffect, useRef, useState } from "react";
import type { PlannerSettings } from "@urs/engine";
import { createLatestGuard } from "../latest";
import { getSim } from "../simClient";
import type { RunOutput } from "../sim.worker";
import { updateRouteMeta, type OpenRoute } from "../storage";

export interface SimulationState {
  out: RunOutput | null;
  outNoSleep: boolean;
  busy: boolean;
  simError: string | null;
  clearOutput: () => void;
}

/**
 * Runs the Web Worker simulation (debounced) whenever `route` or `simSettings` change.
 * Uses `createLatestGuard` so stale worker completions are dropped cleanly.
 */
export function useSimulation(
  route: OpenRoute | null,
  simSettings: PlannerSettings,
  pemula: boolean,
  onMetaUpdated: () => void,
): SimulationState {
  const [out, setOut] = useState<RunOutput | null>(null);
  // Whether the run in `out` was simulated without sleep (kept with the result, not the in-flight settings).
  const [outNoSleep, setOutNoSleep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const runs = useRef(createLatestGuard());

  const clearOutput = useCallback(() => {
    setOut(null);
    setSimError(null);
  }, []);

  useEffect(() => {
    if (!route) return;
    const id = runs.current.next();
    const src = { id: route.meta.id, bytes: route.bytes };
    const noSleepRun = simSettings.sleepMode === "none";
    setBusy(true);
    const t = setTimeout(() => {
      getSim()
        .run(src, simSettings)
        .then((res) => {
          if (!runs.current.isLatest(id)) return;
          setOut(res);
          setOutNoSleep(noSleepRun);
          setSimError(null);
          const km = Math.round(res.distanceM / 100) / 10;
          if (route.meta.distanceKm !== km) {
            void updateRouteMeta({ ...route.meta, distanceKm: km }).then(onMetaUpdated);
          }
        })
        .catch((err: unknown) => {
          if (!runs.current.isLatest(id)) return;
          setOut(null);
          setSimError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (runs.current.isLatest(id)) setBusy(false);
        });
    }, pemula ? 300 : 250);
    return () => clearTimeout(t);
  }, [route, simSettings, pemula, onMetaUpdated]);

  return { out, outNoSleep, busy, simError, clearOutput };
}
