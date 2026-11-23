import { describe, expect, it } from "vitest";
import { epochToZonedLocal, fmtUtcOffset, isValidTimeZone, tzOffsetMs, zonedLocalToEpoch } from "../zoned";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("zoned time", () => {
  it("validates IANA names", () => {
    expect(isValidTimeZone("Asia/Jakarta")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });

  it("fixed-offset zones", () => {
    expect(iso(zonedLocalToEpoch("2026-12-01T16:00", "Asia/Jakarta").epochMs)).toBe("2026-12-01T09:00:00.000Z");
    expect(iso(zonedLocalToEpoch("2026-12-01T16:00", "Asia/Kathmandu").epochMs)).toBe("2026-12-01T10:15:00.000Z");
    expect(tzOffsetMs(Date.UTC(2026, 0, 1), "Asia/Jakarta")).toBe(7 * H);
    expect(fmtUtcOffset(Date.UTC(2026, 0, 1), "Asia/Kathmandu")).toBe("UTC+5:45");
    expect(fmtUtcOffset(Date.UTC(2026, 0, 1), "America/New_York")).toBe("UTC−5");
  });

  it("is independent of the host time zone (round trip)", () => {
    for (const tz of ["Europe/London", "America/Los_Angeles", "Australia/Adelaide", "Pacific/Chatham"]) {
      const r = zonedLocalToEpoch("2026-07-15T08:30", tz);
      expect(r.adjusted).toBeUndefined();
      expect(epochToZonedLocal(r.epochMs, tz)).toBe("2026-07-15T08:30");
    }
  });

  it("DST offsets on both sides (New York)", () => {
    expect(iso(zonedLocalToEpoch("2026-01-15T12:00", "America/New_York").epochMs)).toBe("2026-01-15T17:00:00.000Z");
    expect(iso(zonedLocalToEpoch("2026-07-15T12:00", "America/New_York").epochMs)).toBe("2026-07-15T16:00:00.000Z");
  });

  it("spring-forward gap is shifted forward (02:30 does not exist on 2026-03-08 in New York)", () => {
    const r = zonedLocalToEpoch("2026-03-08T02:30", "America/New_York");
    expect(r.adjusted).toBe("gap");
    expect(iso(r.epochMs)).toBe("2026-03-08T07:30:00.000Z"); // = 03:30 EDT
    expect(epochToZonedLocal(r.epochMs, "America/New_York")).toBe("2026-03-08T03:30");
  });

  it("fall-back overlap picks the earlier instant (01:30 twice on 2026-11-01 in New York)", () => {
    const r = zonedLocalToEpoch("2026-11-01T01:30", "America/New_York");
    expect(r.adjusted).toBe("overlap");
    expect(iso(r.epochMs)).toBe("2026-11-01T05:30:00.000Z"); // 01:30 EDT, not EST
  });

  it("elapsed time across a DST change counts real hours", () => {
    const a = zonedLocalToEpoch("2026-10-31T20:00", "America/New_York").epochMs;
    const b = zonedLocalToEpoch("2026-11-01T08:00", "America/New_York").epochMs;
    expect((b - a) / H).toBe(13); // wall clock says 12 h, the clocks went back 1 h
    const c = zonedLocalToEpoch("2026-03-28T20:00", "Europe/Paris").epochMs;
    const d = zonedLocalToEpoch("2026-03-29T08:00", "Europe/Paris").epochMs;
    expect((d - c) / H).toBe(11);
  });

  it("southern-hemisphere and half-hour DST", () => {
    // Lord Howe: +10:30 standard, +11 summer (30-minute DST).
    expect(tzOffsetMs(Date.UTC(2026, 6, 1), "Australia/Lord_Howe")).toBe(10.5 * H);
    expect(tzOffsetMs(Date.UTC(2026, 0, 1), "Australia/Lord_Howe")).toBe(11 * H);
    expect(tzOffsetMs(Date.UTC(2026, 0, 1), "Australia/Sydney")).toBe(11 * H);
    expect(tzOffsetMs(Date.UTC(2026, 6, 1), "Australia/Sydney")).toBe(10 * H);
  });

  it("rejects malformed input", () => {
    expect(zonedLocalToEpoch("2026-12-01 16:00", "UTC").epochMs).toBeNaN();
    expect(zonedLocalToEpoch("", "UTC").epochMs).toBeNaN();
  });
});
