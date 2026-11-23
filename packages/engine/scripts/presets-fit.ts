/**
 * Fits the beginner-preset level factors (LEVEL_FACTOR in src/presets.ts) on one recorded ride:
 *   pnpm --filter @urs/engine exec tsx scripts/presets-fit.ts <ride.fit|gpx> [--tz Asia/Jakarta]
 * Prints k per level and the finish time for every preset. Ride files stay in data/private/.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  PBP2023_90H,
  PRESET_LEVELS,
  REST_STYLES,
  analyzeRideForCalibration,
  beginnerPreset,
  buildPresetSettings,
  buildRoute,
  epochToZonedLocal,
  parseRouteFile,
  simulate,
  toSimulationInputs,
  type BeginnerInput,
  type PlannerSettings,
  type Route,
} from "../src/index";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { tz: { type: "string", default: "Asia/Jakarta" } } });
const file = positionals[0];
if (!file) throw new Error("usage: presets-fit.ts <ride>");
const cwd = process.env["INIT_CWD"] ?? process.cwd();
const pts = parseRouteFile(new Uint8Array(readFileSync(resolve(cwd, file)))).points;
const route: Route = buildRoute(pts);
const startMs = analyzeRideForCalibration(pts).startMs;
const tz = values.tz ?? "Asia/Jakarta";
const startLocal = epochToZonedLocal(startMs, tz).slice(0, 16);

const elapsedH = (s: PlannerSettings) => {
  const { rider, strategy } = toSimulationInputs({ ...s, startLocal, timeZone: tz });
  const r = simulate(route, rider, strategy).scenarios.base;
  return { totalH: r.totalTimeS / 3600, movingH: r.movingTimeS / 3600, sleeps: r.sleepCount, sleepH: r.sleepTimeS / 3600 };
};
const base: BeginnerInput = { level: "sedang", restStyle: "tidur-malam" };
const ref = elapsedH(buildPresetSettings(base, 1)).totalH;
console.log(`${file}: ${route.distanceM / 1000} km, start ${startLocal} ${tz}; sedang/tidur-malam elapsed ${ref.toFixed(2)} h`);

function solve(target: number): number {
  // Higher k → faster → lower ratio. Bisection on k.
  let lo = 0.5, hi = 2;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const ratio = elapsedH(buildPresetSettings(base, mid)).totalH / ref;
    if (ratio > target) lo = mid; else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * 1000) / 1000;
}
const kSantai = solve(PBP2023_90H.p75OverP50);
const kKencang = solve(PBP2023_90H.p25OverP50);
console.log(`k santai ${kSantai} (target ${PBP2023_90H.p75OverP50}), k kencang ${kKencang} (target ${PBP2023_90H.p25OverP50})`);
const ks = { santai: kSantai, sedang: 1, kencang: kKencang };

console.log("\nlevel/restStyle → flat km/h, stops min/100km, sleep → elapsed (moving, sleeps)");
for (const level of PRESET_LEVELS)
  for (const restStyle of REST_STYLES) {
    const s = buildPresetSettings({ level, restStyle }, ks[level]);
    const e = elapsedH(s);
    const conf = beginnerPreset({ level, restStyle }).meta.confidence;
    console.log(`${level.padEnd(8)} ${restStyle.padEnd(16)} flat ${s.flatSpeedKmh} stops ${s.stopMinPer100Km} sleep ${s.clockMinRidingH >= 48 ? "safety-only" : "clock"} → ${e.totalH.toFixed(2)} h (ratio ${(e.totalH / ref).toFixed(3)}; moving ${e.movingH.toFixed(2)} h, ${e.sleeps} sleeps ${e.sleepH.toFixed(2)} h) [${conf}]`);
  }
