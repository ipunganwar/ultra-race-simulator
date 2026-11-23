import { describe, expect, it } from "vitest";
import { snapWaypointsToRoute } from "../checkpoints";
import { parseGpx } from "../gpx";
import { buildRoute } from "../route";
import gpxText from "./fixtures/route-checkpoints.gpx?raw";

describe("snapWaypointsToRoute", () => {
  const gpx = parseGpx(gpxText);
  const route = buildRoute(gpx.points);
  const { snapped, skipped } = snapWaypointsToRoute(route, gpx.waypoints);

  it("snaps on-route waypoints to the nearest km, sorted by distance", () => {
    expect(snapped.map((s) => s.name)).toEqual(["CP1 Bogor", "CP2 Puncak", "Finish"]);
    expect(snapped[0]?.distM).toBeCloseTo(20_000, -2);
    expect(snapped[0]?.offsetM).toBeGreaterThan(20);
    expect(snapped[0]?.offsetM).toBeLessThan(80);
    expect(snapped[1]?.distM).toBeCloseTo(45_000, -2);
    expect(snapped[2]?.distM).toBeCloseTo(route.distanceM, 0);
  });

  it("skips waypoints far from the route", () => {
    expect(skipped.map((s) => s.name)).toEqual(["Jauh"]);
    expect(skipped[0]?.offsetM).toBeGreaterThan(2000);
  });
});
