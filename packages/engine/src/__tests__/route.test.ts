import { describe, expect, it } from "vitest";
import { haversineM } from "../geo";
import { parseGpx } from "../gpx";
import { ascentDescent, buildRoute, smooth } from "../route";
import { M_PER_DEG_LAT, hillyProfile, syntheticGpx } from "./helpers";

describe("haversineM", () => {
  it("one degree of latitude ≈ 111.2 km", () => {
    expect(haversineM(0, 0, 1, 0)).toBeCloseTo(M_PER_DEG_LAT, 3);
  });
  it("is zero for the same point", () => {
    expect(haversineM(-6.2, 106.8, -6.2, 106.8)).toBe(0);
  });
});

describe("smoothing + ascent", () => {
  it("noise on a flat road does not become climbing", () => {
    const noisy = Array.from({ length: 1000 }, (_, i) => (i % 2 === 0 ? 3 : -3));
    expect(ascentDescent(noisy, 0).ascentM).toBeGreaterThan(2000);
    expect(ascentDescent(smooth(noisy, 5), 5).ascentM).toBe(0);
  });

  it("peak/valley hysteresis preserves climb crests and ignores small mid-climb dips", () => {
    // Climb 0 -> 104.9 (with a small 3 m dip at 50 -> 47), then descend to 90: full 104.9 m climb, 14.9 m descent.
    const r = ascentDescent([0, 50, 47, 100, 104.9, 90], 5);
    expect(r.ascentM).toBeCloseTo(104.9, 5);
    expect(r.descentM).toBeCloseTo(14.9, 5);
  });
});

describe("buildRoute", () => {
  const route = buildRoute(parseGpx(syntheticGpx(30_000, 50, hillyProfile)).points);

  it("distance and ascent are close to the synthetic truth", () => {
    expect(route.distanceM).toBeCloseTo(30_000, -1);
    expect(route.ascentM).toBeGreaterThan(480);
    expect(route.ascentM).toBeLessThan(530);
  });

  it("segments cover the route at ~100 m with sensible grades", () => {
    expect(route.segments.length).toBeGreaterThanOrEqual(299);
    const mid = route.segments.find((s) => s.startM >= 15_000);
    expect(mid?.gradePct).toBeCloseTo(5, 0);
  });

  it("fills missing elevation and warns when none exists", () => {
    const r = buildRoute([{ lat: 0, lon: 0 }, { lat: 0.01, lon: 0 }]);
    expect(r.warnings[0]).toMatch(/datar/);
    expect(r.ascentM).toBe(0);
  });

  it("prefers monotonic device distM (FIT wheel sensor) when plausible", () => {
    const r = buildRoute([
      { lat: 0, lon: 0, ele: 10, distM: 0 },
      { lat: 0.001, lon: 0, ele: 10, distM: 120 },
      { lat: 0.002, lon: 0, ele: 10, distM: 240 },
    ]);
    expect(r.distanceM).toBeCloseTo(240, 3);
  });

  it("raises ascent threshold and warns on noisy non-barometric GPS elevation", () => {
    // 50 points spaced ~100 m apart with ±3 m oscillating noise → jitter ≈ 6 m → threshold raised to 8 m → 0 m ascent.
    const pts = Array.from({ length: 50 }, (_, i) => ({
      lat: i * 0.0009,
      lon: 110,
      ele: 100 + (i % 2 === 0 ? 3 : -3),
    }));
    const r = buildRoute(pts);
    expect(r.warnings.some((w) => w.includes("berisik"))).toBe(true);
    expect(r.ascentM).toBe(0);
  });
});
