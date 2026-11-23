import { haversineM } from "./geo";
import type { GpxPoint } from "./gpx";
import type { Route } from "./route";

export interface SnappedWaypoint {
  name: string;
  distM: number;
  /** Distance from the waypoint to the nearest route sample. */
  offsetM: number;
}

/**
 * Snap GPX waypoints to the nearest route sample (resolution = route step, default 100 m).
 * Waypoints further than `maxOffsetM` from the route are skipped (placeholder threshold).
 * On routes that pass the same place twice (loops, out-and-back) the FIRST nearest pass wins —
 * the user must fix such checkpoints manually.
 */
export function snapWaypointsToRoute(
  route: Route,
  waypoints: (GpxPoint & { name?: string })[],
  maxOffsetM = 2000,
): { snapped: SnappedWaypoint[]; skipped: { name: string; offsetM: number }[] } {
  const snapped: SnappedWaypoint[] = [];
  const skipped: { name: string; offsetM: number }[] = [];
  waypoints.forEach((w, i) => {
    const name = w.name ?? `WPT ${i + 1}`;
    let best = Infinity;
    let bestDist = 0;
    for (const s of route.segments) {
      const d = haversineM(w.lat, w.lon, s.lat, s.lon);
      if (d < best - 1e-6) {
        best = d;
        bestDist = s.startM;
      }
    }
    const last = route.segments[route.segments.length - 1];
    if (last && route.endLat !== undefined && route.endLon !== undefined) {
      const d = haversineM(w.lat, w.lon, route.endLat, route.endLon);
      if (d < best - 1e-6) {
        best = d;
        bestDist = route.distanceM;
      }
    }
    if (best <= maxOffsetM) snapped.push({ name, distM: bestDist, offsetM: best });
    else skipped.push({ name, offsetM: best });
  });
  snapped.sort((a, b) => a.distM - b.distM);
  return { snapped, skipped };
}
