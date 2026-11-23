import { describe, expect, it } from "vitest";
import { GpxError, parseGpx } from "../gpx";
import small from "./fixtures/small.gpx?raw";

describe("parseGpx", () => {
  it("parses track points across segments, waypoints and name", () => {
    const r = parseGpx(small);
    expect(r.source).toBe("trk");
    expect(r.name).toBe("Fixture Kecil");
    expect(r.points).toHaveLength(5);
    expect(r.points[0]).toEqual({ lat: -6.2, lon: 106.8, ele: 10 });
    expect(r.points[3]?.ele).toBeUndefined();
    expect(r.waypoints).toEqual([{ lat: -6.2, lon: 106.8, name: "CP1 Start" }]);
    expect(r.warnings.some((w) => w.includes("elevasi"))).toBe(true);
  });

  it("falls back to route points and handles namespace prefixes", () => {
    const xml = `<g:gpx xmlns:g="x"><g:rte><g:rtept lat="1" lon="2"><g:ele>5</g:ele></g:rtept><g:rtept lat="1.001" lon="2"/></g:rte></g:gpx>`;
    const r = parseGpx(xml);
    expect(r.source).toBe("rte");
    expect(r.points).toEqual([{ lat: 1, lon: 2, ele: 5 }, { lat: 1.001, lon: 2 }]);
  });

  it("skips invalid coordinates with a warning", () => {
    const xml = `<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="999" lon="2"/><trkpt lat="abc" lon="2"/><trkpt lat="1.01" lon="2"/></trkseg></trk></gpx>`;
    const r = parseGpx(xml);
    expect(r.points).toHaveLength(2);
    expect(r.warnings.filter((w) => w.includes("invalid"))).toHaveLength(2);
  });

  it("rejects non-GPX, too few points, and oversize input", () => {
    expect(() => parseGpx("<kml></kml>")).toThrow(GpxError);
    expect(() => parseGpx(`<gpx><trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>`)).toThrow(GpxError);
    expect(() => parseGpx(small, { maxChars: 100, maxPoints: 10 })).toThrow(/terlalu besar/);
    expect(() => parseGpx(small, { maxChars: 1e6, maxPoints: 2 })).toThrow(/Terlalu banyak/);
  });
});
