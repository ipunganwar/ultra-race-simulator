/**
 * Back-test CLI: compare predicted vs actual moving time on a recorded ride (GPX or FIT).
 *   pnpm backtest <ride.gpx|ride.fit> --mass 85 [--cda 0.32] [--crr 0.0045] [--np] [--power 180] [--json]
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { backtestRide, parseRouteFile } from "../src/index";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mass: { type: "string" },
    cda: { type: "string" },
    crr: { type: "string" },
    power: { type: "string" },
    np: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

const usage = "Usage: pnpm backtest <ride.gpx|ride.fit> --mass <kg total> [--cda 0.32] [--crr 0.0045] [--np] [--power W] [--json]";
const file = positionals[0];
if (values.help || !file) {
  console.log(usage);
  process.exit(file ? 0 : 1);
}
if (values.mass === undefined) {
  console.error("--mass (rider + bike + gear, kg) wajib diisi.\n" + usage);
  process.exit(1);
}

const num = (s: string | undefined): number | undefined => (s === undefined ? undefined : Number(s));
const fmt = (s: number): string => `${Math.floor(s / 3600)}h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")}m`;

try {
  // pnpm runs scripts in the package dir; INIT_CWD is where the user ran the command.
  const path = resolve(process.env["INIT_CWD"] ?? process.cwd(), file);
  const gpx = parseRouteFile(new Uint8Array(readFileSync(path)));
  const opts: Parameters<typeof backtestRide>[1] = { massKg: Number(values.mass), powerSource: values.np ? "np" : "avg" };
  const cda = num(values.cda);
  const crr = num(values.crr);
  const power = num(values.power);
  if (cda !== undefined) opts.cdA = cda;
  if (crr !== undefined) opts.crr = crr;
  if (power !== undefined) opts.powerW = power;
  const r = backtestRide(gpx.points, opts);
  if (values.json) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    const a = r.analysis;
    console.log(`File          : ${path}${gpx.name ? ` (${gpx.name})` : ""}`);
    console.log(`Distance      : ${(a.distanceM / 1000).toFixed(1)} km, ${gpx.points.length} points`);
    console.log(`Elapsed       : ${fmt(a.elapsedTimeS)}`);
    console.log(`Power         : avg ${a.avgPowerW?.toFixed(0) ?? "-"} W, NP ${a.normalizedPowerW?.toFixed(0) ?? "-"} W, coverage ${(a.powerCoverage * 100).toFixed(0)}%`);
    console.log(`Power used    : ${r.powerUsedW.toFixed(0)} W (${r.powerSource})`);
    console.log(`Moving actual : ${fmt(r.actualMovingTimeS)}`);
    console.log(`Moving pred.  : ${fmt(r.predictedMovingTimeS)}`);
    console.log(`Error         : ${r.errorPct >= 0 ? "+" : ""}${r.errorPct.toFixed(1)}% (${r.errorPct < 0 ? "model terlalu optimis" : "model terlalu pesimis"})`);
    for (const w of gpx.warnings.slice(0, 5)) console.log(`Warning       : ${w}`);
  }
} catch (e) {
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
