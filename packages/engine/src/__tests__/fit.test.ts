import { readFileSync } from "node:fs";
import FitParser from "fit-file-parser";
import { describe, expect, it } from "vitest";
import { FitError, isFit, parseFit } from "../fit";
import { FIT_EPOCH_MS, decodeFit, fitCrc } from "../fitDecode";
import { detectRouteFormat, parseRouteFile, routeIdFromBytes } from "../routeFile";
import { analyzeRide } from "../backtest";

const fixture = () => new Uint8Array(readFileSync(new URL("./fixtures/ride-small.fit", import.meta.url)));

/** Hand-built FIT bytes, to cover what the fixture encoder cannot write (compressed headers, big-endian, dev fields). */
function buildFit(body: number[], opts: { badCrc?: boolean; truncate?: number } = {}): Uint8Array {
  const header = [14, 0x20, 0x54, 0x08, ...u32(body.length), 0x2e, 0x46, 0x49, 0x54, 0, 0];
  const bytes = new Uint8Array([...header, ...body, 0, 0]);
  const hc = fitCrc(bytes, 0, 12);
  bytes[12] = hc & 0xff;
  bytes[13] = hc >> 8;
  const crc = fitCrc(bytes, 0, 14 + body.length) ^ (opts.badCrc ? 1 : 0);
  bytes[14 + body.length] = crc & 0xff;
  bytes[15 + body.length] = crc >> 8;
  return opts.truncate ? bytes.slice(0, bytes.length - opts.truncate) : bytes;
}
function u32(v: number, be = false): number[] {
  const a = [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  return be ? a.reverse() : a;
}
const i32 = (v: number, be = false) => u32(v >>> 0, be);
const semi = (deg: number) => Math.round((deg * 2 ** 31) / 180);

describe("FIT decoding", () => {
  it("detects FIT by header, not extension", () => {
    expect(isFit(fixture())).toBe(true);
    expect(detectRouteFormat(new TextEncoder().encode("<gpx></gpx>"))).toBe("gpx");
  });

  it("parses the fixture: records, time, power, altitude, course points", () => {
    const r = parseFit(fixture());
    expect(r.source).toBe("fit");
    expect(r.points).toHaveLength(289);
    expect(r.points[0]?.lat).toBeCloseTo(-6.2, 6);
    expect(r.points[0]?.lon).toBeCloseTo(106.8, 6);
    expect(new Date(r.points[0]?.time ?? 0).toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(r.points[1]?.powerW).toBe(171);
    expect(r.points[0]?.ele).toBeCloseTo(50, 1);
    expect(r.waypoints.map((w) => w.name)).toEqual(["CP FIT A", "CP FIT B"]);
    expect(r.warnings).toEqual([]);
    const a = analyzeRide(r.points);
    expect(a.distanceM / 1000).toBeCloseTo(20, 0);
    expect(a.avgPowerW).toBeGreaterThan(170);
  });

  it("agrees with fit-file-parser (independent decoder) on the fixture", async () => {
    const b = fixture();
    const ref = await new FitParser({ force: false }).parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    const ours = parseFit(b);
    const recs = ref.records as { position_lat: number; position_long: number; power: number; timestamp: Date }[];
    expect(ours.points.length).toBe(recs.length);
    for (const i of [0, 100, 288]) {
      expect(ours.points[i]?.lat).toBeCloseTo(recs[i]?.position_lat ?? NaN, 7);
      expect(ours.points[i]?.lon).toBeCloseTo(recs[i]?.position_long ?? NaN, 7);
      expect(ours.points[i]?.powerW).toBe(recs[i]?.power);
      expect(ours.points[i]?.time).toBe(recs[i]?.timestamp.getTime());
    }
  });

  it("handles compressed-timestamp headers, big-endian definitions and developer fields", () => {
    const t0 = 1_000_000_000; // FIT seconds
    const body = [
      // Definition, local 0, big-endian, record(20): timestamp, lat, lon — with 1 developer field (2 bytes)
      0x60, 0, 1, 0, 20, 3, 253, 4, 0x86, 0, 4, 0x85, 1, 4, 0x85, 1, 0, 2, 0,
      0x00, ...u32(t0, true), ...i32(semi(-6.2), true), ...i32(semi(106.8), true), 0xaa, 0xbb,
      // Definition, local 1, little-endian, record without timestamp: lat, lon, power
      0x41, 0, 0, 20, 0, 3, 0, 4, 0x85, 1, 4, 0x85, 7, 2, 0x84,
      // Compressed header: local 1, offset = (t0 + 3) & 31
      0x80 | (1 << 5) | ((t0 + 3) & 0x1f), ...i32(semi(-6.199)), ...i32(semi(106.8)), 200, 0,
      // power invalid (0xFFFF) → undefined
      0x80 | (1 << 5) | ((t0 + 20) & 0x1f), ...i32(semi(-6.198)), ...i32(semi(106.8)), 0xff, 0xff,
    ];
    const d = decodeFit(buildFit(body));
    expect(d.warnings).toEqual([]);
    expect(d.records.map((r) => (r.timestampMs ?? 0) - FIT_EPOCH_MS)).toEqual([t0 * 1000, (t0 + 3) * 1000, (t0 + 20) * 1000]);
    expect(d.records[0]?.lat).toBeCloseTo(-6.2, 6);
    expect(d.records[1]?.powerW).toBe(200);
    expect(d.records[2]?.powerW).toBeUndefined();
  });

  it("reports (does not fail on) a bad CRC and truncation", () => {
    const body = [0x40, 0, 0, 20, 0, 2, 0, 4, 0x85, 1, 4, 0x85, 0x00, ...i32(semi(1)), ...i32(semi(2)), 0x00, ...i32(semi(1.001)), ...i32(semi(2))];
    expect(decodeFit(buildFit(body, { badCrc: true })).warnings.join()).toMatch(/CRC/);
    const cut = decodeFit(buildFit(body, { truncate: 6 }));
    expect(cut.warnings.join()).toMatch(/terpotong/);
    expect(cut.records).toHaveLength(1);
  });

  it("rejects non-FIT data, files without GPS, and over-limit input", () => {
    expect(() => parseFit(new Uint8Array(20))).toThrow(FitError);
    const noGps = buildFit([0x40, 0, 0, 20, 0, 1, 7, 2, 0x84, 0x00, 100, 0, 0x00, 120, 0]);
    expect(() => parseFit(noGps)).toThrow(/posisi GPS/);
    expect(() => parseFit(fixture(), { maxBytes: 1000, maxRecords: 10 })).toThrow(/terlalu besar/);
    expect(() => parseFit(fixture(), { maxBytes: 1e9, maxRecords: 10 })).toThrow(/Terlalu banyak record/);
    expect(() => decodeFit(buildFit([0x00, 1, 2, 3]))).toThrow(/tanpa definisi/);
  });

  it("parseRouteFile routes by content; route id is stable and content-sensitive", async () => {
    const fit = fixture();
    expect(parseRouteFile(fit).format).toBe("fit");
    const gpx = new Uint8Array(readFileSync(new URL("./fixtures/small.gpx", import.meta.url)));
    expect(parseRouteFile(gpx).format).toBe("gpx");
    const id1 = await routeIdFromBytes(fit);
    expect(id1).toMatch(/^r[0-9a-f]{16}$/);
    expect(await routeIdFromBytes(fixture())).toBe(id1);
    const changed = fit.slice();
    changed[100] = (changed[100] ?? 0) ^ 1;
    expect(await routeIdFromBytes(changed)).not.toBe(id1);
  });
});
