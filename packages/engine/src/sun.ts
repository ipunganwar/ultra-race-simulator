// Solar position following NOAA's Solar Calculator (Jean Meeus, "Astronomical Algorithms"):
// https://gml.noaa.gov/grad/solcalc/calcdetails.html — good to well under a minute for sunrise/sunset
// outside polar regions. (The simpler fractional-year formula was tried first and was off by up to
// ~0.5° in declination around the equinoxes vs suncalc, so it was replaced.)
// Own implementation (no runtime dependency): pure, typed, worker-safe. Cross-checked against
// `suncalc` in tests.

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;

/** Sun is considered up when its geometric elevation is above this (refraction + solar radius). */
export const SUNRISE_ELEVATION_DEG = -0.833;

const mod360 = (x: number): number => ((x % 360) + 360) % 360;

/** Equation of time (minutes) and solar declination (radians) at an instant. */
export function solarParams(ms: number): { eqTimeMin: number; declRad: number } {
  const jd = ms / DAY_MS + 2440587.5;
  const t = (jd - 2451545) / 36525; // Julian centuries since J2000
  const l0 = mod360(280.46646 + t * (36000.76983 + t * 0.0003032)); // mean longitude, deg
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t); // mean anomaly, deg
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t); // orbit eccentricity
  const c =
    Math.sin(m * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m * RAD) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m * RAD) * 0.000289; // equation of center
  const omega = 125.04 - 1934.136 * t;
  const appLong = l0 + c - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const declRad = Math.asin(Math.sin(eps * RAD) * Math.sin(appLong * RAD));
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const l0r = l0 * RAD;
  const mr = m * RAD;
  const eqTimeMin =
    (4 / RAD) *
    (y * Math.sin(2 * l0r) -
      2 * e * Math.sin(mr) +
      4 * e * y * Math.sin(mr) * Math.cos(2 * l0r) -
      0.5 * y * y * Math.sin(4 * l0r) -
      1.25 * e * e * Math.sin(2 * mr));
  return { eqTimeMin, declRad };
}

/** Geometric solar elevation in degrees at an instant and place (lon positive east). */
export function solarElevationDeg(ms: number, latDeg: number, lonDeg: number): number {
  const { eqTimeMin, declRad } = solarParams(ms);
  const d = new Date(ms);
  const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  const trueSolarMin = utcMin + eqTimeMin + 4 * lonDeg;
  const haRad = (trueSolarMin / 4 - 180) * RAD;
  const lat = latDeg * RAD;
  const cosZen = Math.sin(lat) * Math.sin(declRad) + Math.cos(lat) * Math.cos(declRad) * Math.cos(haRad);
  return 90 - Math.acos(Math.max(-1, Math.min(1, cosZen))) / RAD;
}

export function isNight(ms: number, latDeg: number, lonDeg: number): boolean {
  return solarElevationDeg(ms, latDeg, lonDeg) < SUNRISE_ELEVATION_DEG;
}

export interface SunTimes {
  /** UTC epoch ms, or null when the sun doesn't rise/set that day (polar day/night). */
  sunriseMs: number | null;
  sunsetMs: number | null;
  solarNoonMs: number;
  polar?: "day" | "night";
}

/** Sunrise/sunset for the solar day (at this longitude) whose solar noon is nearest to `ms`. */
export function sunTimes(ms: number, latDeg: number, lonDeg: number): SunTimes {
  const d = new Date(ms);
  let base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const noonAt = (b: number): number => b + (720 - 4 * lonDeg - solarParams(b + DAY_MS / 2).eqTimeMin) * 60_000;
  let noon = noonAt(base);
  if (noon - ms > DAY_MS / 2) base -= DAY_MS;
  else if (ms - noon > DAY_MS / 2) base += DAY_MS;
  noon = noonAt(base);

  const { eqTimeMin, declRad } = solarParams(noon);
  const lat = latDeg * RAD;
  const cosHa =
    Math.cos((90 - SUNRISE_ELEVATION_DEG) * RAD) / (Math.cos(lat) * Math.cos(declRad)) - Math.tan(lat) * Math.tan(declRad);
  if (cosHa > 1) return { sunriseMs: null, sunsetMs: null, solarNoonMs: noon, polar: "night" };
  if (cosHa < -1) return { sunriseMs: null, sunsetMs: null, solarNoonMs: noon, polar: "day" };
  const haDeg = Math.acos(cosHa) / RAD;
  return {
    sunriseMs: base + (720 - 4 * (lonDeg + haDeg) - eqTimeMin) * 60_000,
    sunsetMs: base + (720 - 4 * (lonDeg - haDeg) - eqTimeMin) * 60_000,
    solarNoonMs: noon,
  };
}
