import { describe, expect, it } from "vitest";
import * as SunCalc from "suncalc";
import { isNight, solarElevationDeg, sunTimes } from "../sun";

// Reference: suncalc (independent implementation). Tolerances: 2 min for rise/set; 0.15° for elevation
// above 15° (suncalc's altitude includes refraction, which is < 0.07° there).
const places = [
  { name: "Jakarta", lat: -6.2, lon: 106.8 },
  { name: "Oslo", lat: 59.91, lon: 10.75 },
  { name: "Sydney", lat: -33.87, lon: 151.21 },
  { name: "Denver", lat: 39.74, lon: -104.99 },
];
const dates = ["2026-03-20", "2026-06-21", "2026-09-23", "2026-12-21"];

describe("sunTimes vs suncalc", () => {
  for (const p of places)
    for (const d of dates)
      it(`${p.name} ${d}`, () => {
        const approxNoon = Date.parse(`${d}T12:00:00Z`) - (p.lon / 15) * 3600_000;
        const mine = sunTimes(approxNoon, p.lat, p.lon);
        const ref = SunCalc.getTimes(new Date(mine.solarNoonMs), p.lat, p.lon);
        expect(Math.abs(mine.solarNoonMs - ref.solarNoon.getTime()) / 60_000).toBeLessThan(2);
        expect(mine.sunriseMs).not.toBeNull();
        expect(Math.abs((mine.sunriseMs ?? 0) - (ref.sunrise?.getTime() ?? NaN)) / 60_000).toBeLessThan(2);
        expect(Math.abs((mine.sunsetMs ?? 0) - (ref.sunset?.getTime() ?? NaN)) / 60_000).toBeLessThan(2);
      });

  it("polar night and polar day (Tromsø)", () => {
    const lat = 69.65;
    const lon = 18.96;
    const winter = sunTimes(Date.parse("2026-12-21T11:00:00Z"), lat, lon);
    const summer = sunTimes(Date.parse("2026-06-21T11:00:00Z"), lat, lon);
    expect(winter.polar).toBe("night");
    expect(summer.polar).toBe("day");
    expect(SunCalc.getTimes(new Date(winter.solarNoonMs), lat, lon).alwaysDown).toBe(true);
    expect(SunCalc.getTimes(new Date(summer.solarNoonMs), lat, lon).alwaysUp).toBe(true);
  });
});

describe("solarElevationDeg vs suncalc", () => {
  it("agrees within 0.15° when the sun is above 15°", () => {
    let checked = 0;
    for (const p of places)
      for (const d of dates)
        for (let h = 0; h < 24; h += 2) {
          const t = Date.parse(`${d}T00:00:00Z`) + h * 3600_000;
          const ref = SunCalc.getPosition(new Date(t), p.lat, p.lon).altitude;
          if (ref < 15) continue;
          expect(Math.abs(solarElevationDeg(t, p.lat, p.lon) - ref)).toBeLessThan(0.15);
          checked++;
        }
    expect(checked).toBeGreaterThan(30);
  });

  it("isNight in Jakarta: 20:00 WIB dark, 12:00 WIB light", () => {
    expect(isNight(Date.parse("2026-12-01T13:00:00Z"), -6.2, 106.8)).toBe(true);
    expect(isNight(Date.parse("2026-12-01T05:00:00Z"), -6.2, 106.8)).toBe(false);
  });
});
