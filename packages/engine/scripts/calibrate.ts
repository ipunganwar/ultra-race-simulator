/**
 * Calibrate speed mode (no power meter) from recorded rides, with leave-one-out back-tests.
 *   pnpm calibrate <ride1.fit|gpx> <ride2> ... [--mass 84] [--cda 0.32] [--crr 0.0045] [--long-stop 60] [--json out.json]
 * Per ride: moving/stopped time, short stops, long stops (sleep candidates), speed vs grade, flat-speed decay, day vs night.
 * Then for each ride: fit parameters on the OTHER rides, predict this one (moving + elapsed), compare with actual.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  GRADE_EDGES,
  RHO_SEA_LEVEL,
  analyzeRideForCalibration,
  buildRoute,
  calibrateSpeedMode,
  parseRouteFile,
  powerForSpeedW,
  simulate,
  type Route,
  type RideStats,
  type RiderInput,
  type StrategyInput,
} from "../src/index";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mass: { type: "string", default: "84" },
    cda: { type: "string", default: "0.32" },
    crr: { type: "string", default: "0.0045" },
    "long-stop": { type: "string", default: "60" },
    json: { type: "string" },
  },
});
if (positionals.length === 0) {
  console.log("Usage: pnpm calibrate <ride...> [--mass 84] [--cda 0.32] [--crr 0.0045] [--long-stop 60] [--json out.json]");
  process.exit(1);
}
const massKg = Number(values.mass);
const cdA = Number(values.cda);
const crr = Number(values.crr);
const longStopMin = Number(values["long-stop"]);
const cwd = process.env["INIT_CWD"] ?? process.cwd();

interface Ride {
  name: string;
  route: Route;
  stats: RideStats;
}
const rides: Ride[] = positionals.map((f) => {
  const r = parseRouteFile(new Uint8Array(readFileSync(resolve(cwd, f))));
  return { name: basename(f), route: buildRoute(r.points), stats: analyzeRideForCalibration(r.points, { longStopMin }) };
});

interface Params {
  basePowerW: number;
  flatSpeedKmh?: number;
  fatigue: number;
  climb: number;
  descent: number;
  stopMinPer100Km: number;
  sleepAfterH: number;
  sleepMin: number;
  nightPct: number;
  nightMaxKmh: number;
  /** Grade (±%) from which climb/descent power factors apply. */
  thresholdPct: number;
  maxKmh: number;
}
const powerFor = (kmh: number) => powerForSpeedW(kmh / 3.6, { gradePct: 0, massKg, cdA, crr, rho: RHO_SEA_LEVEL, drivetrainEff: 0.975 });

function run(ride: Ride, p: Params, scenarios = false) {
  const rider: RiderInput = { massKg, cdA, crr, basePowerW: p.basePowerW, fatigueDecayPctPerHour: p.fatigue, climbPowerFactor: p.climb, descentPowerFactor: p.descent, climbThresholdPct: p.thresholdPct, descentThresholdPct: p.thresholdPct, maxSpeedKmh: p.maxKmh };
  const strategy: StrategyInput = {
    stopMinPer100Km: p.stopMinPer100Km,
    sleepMode: p.sleepAfterH > 0 ? "interval" : "none",
    sleepAfterRidingHours: p.sleepAfterH,
    sleepDurationMin: p.sleepMin,
    nightEnabled: true,
    nightPowerFactor: p.nightPct / 100,
    nightMaxSpeedKmh: p.nightMaxKmh,
    startEpochMs: ride.stats.startMs,
  };
  if (!scenarios) Object.assign(strategy, { scenarioPowerPct: 0, scenarioStopPct: 0 });
  return simulate(ride.route, rider, strategy);
}

/** Model speed per grade bin (time-weighted), from simulated segments. */
function modelBins(ride: Ride, p: Params): number[] {
  const sim = run(ride, { ...p, stopMinPer100Km: 0, sleepAfterH: 0 });
  const d = new Array<number>(GRADE_EDGES.length - 1).fill(0);
  const t = new Array<number>(GRADE_EDGES.length - 1).fill(0);
  for (const s of sim.segments) {
    const j = GRADE_EDGES.findIndex((lo, k) => s.gradePct >= lo && s.gradePct < (GRADE_EDGES[k + 1] ?? Infinity));
    if (j < 0) continue;
    d[j] = (d[j] ?? 0) + (s.endM - s.startM);
    t[j] = (t[j] ?? 0) + s.timeS;
  }
  return d.map((x, j) => ((t[j] ?? 0) > 0 ? (x / (t[j] ?? 1)) * 3.6 : NaN));
}

function binError(train: Ride[], p: Params, pick: (lo: number, hi: number) => boolean): number {
  let e = 0;
  for (const r of train) {
    const m = modelBins(r, p);
    r.stats.gradeBins.forEach((b, j) => {
      const mv = m[j] ?? NaN;
      if (!pick(b.lo, b.hi) || !Number.isFinite(mv) || !Number.isFinite(b.kmh) || b.movingS < 600) return;
      e += b.movingS * Math.log(mv / b.kmh) ** 2;
    });
  }
  return e;
}

function fit(train: Ride[]): Params {
  const c = calibrateSpeedMode(train.map((r) => r.stats), { massKg, cdA, crr });
  const p: Params = {
    basePowerW: powerFor(c.flatSpeedKmh),
    flatSpeedKmh: c.flatSpeedKmh,
    fatigue: c.fatigueDecayPctPerHour,
    climb: 1.15,
    descent: 0.3,
    stopMinPer100Km: c.stopMinPer100Km,
    sleepAfterH: c.sleepAfterRidingHours ?? 0,
    sleepMin: c.sleepDurationMin ?? 0,
    nightPct: c.nightPowerPct ?? 90,
    nightMaxKmh: 45,
    thresholdPct: 2,
    maxKmh: 60,
  };
  // Grade response: match the training rides' speed per grade bin (|grade| ≥ 1 %), not total time.
  // Searched: threshold, climb power factor; then descent power factor × max-speed cap (riders brake).
  let bestTotal = Infinity;
  let chosen = p;
  for (const thresholdPct of [0.5, 1, 1.5, 2]) {
    const q = { ...p, thresholdPct };
    let bc = Infinity;
    for (let k = 80; k <= 200; k += 10) {
      const e = binError(train, { ...q, climb: k / 100 }, (lo) => lo >= 1);
      if (e < bc) [bc, q.climb] = [e, k / 100];
    }
    let bd = Infinity;
    for (const maxKmh of [30, 35, 40, 45, 50, 60]) {
      for (let k = 0; k <= 100; k += 10) {
        const e = binError(train, { ...q, descent: k / 100, maxKmh }, (_lo, hi) => hi <= -1);
        if (e < bd) {
          bd = e;
          q.descent = k / 100;
          q.maxKmh = maxKmh;
        }
      }
    }
    if (bc + bd < bestTotal) [bestTotal, chosen] = [bc + bd, q];
  }
  return chosen;
}

const OLD_DEFAULTS: Params = { basePowerW: 220 * 0.65, fatigue: 0.5, climb: 1.15, descent: 0.3, stopMinPer100Km: 20, sleepAfterH: 18, sleepMin: 90, nightPct: 90, nightMaxKmh: 45, thresholdPct: 2, maxKmh: 60 };

const h = (s: number) => `${Math.floor(s / 3600)}h${String(Math.round((s % 3600) / 60)).padStart(2, "0")}`;
const pct = (pred: number, act: number) => ((pred - act) / act) * 100;
const sgn = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}%`;

function evaluate(ride: Ride, p: Params) {
  const sim = run(ride, p);
  const sc = run(ride, p, true).scenarios;
  const a = ride.stats;
  return {
    movingPredS: sim.scenarios.base.movingTimeS,
    elapsedPredS: sim.scenarios.base.totalTimeS,
    sleepsPred: sim.scenarios.base.sleepCount,
    movingErrPct: pct(sim.scenarios.base.movingTimeS, a.movingS),
    elapsedErrPct: pct(sim.scenarios.base.totalTimeS, a.elapsedS),
    rangeS: [sc.optimistic.totalTimeS, sc.conservative.totalTimeS] as [number, number],
    inRange: a.elapsedS >= sc.optimistic.totalTimeS && a.elapsedS <= sc.conservative.totalTimeS,
    binsModel: modelBins(ride, p),
  };
}

const report: Record<string, unknown> = { massKg, cdA, crr, longStopMin, rides: [] as unknown[] };
console.log(`Rider assumed: mass ${massKg} kg, CdA ${cdA}, Crr ${crr}. Long stop ≥ ${longStopMin} min.\n`);
for (const r of rides) {
  const s = r.stats;
  console.log(`== ${r.name}: ${s.distanceKm.toFixed(1)} km, ascent (engine) ${Math.round(r.route.ascentM)} m, elapsed ${h(s.elapsedS)}, moving ${h(s.movingS)}, stopped ${((s.stoppedS / s.elapsedS) * 100).toFixed(0)}%`);
  console.log(`   short stops ${s.shortStopCount}× = ${h(s.shortStopS)} (${s.shortStopMinPer100Km.toFixed(0)} min/100 km); long stops: ${s.longStops.map((l) => `${Math.round(l.durationS / 60)} min @ km ${l.atKm.toFixed(0)} after ${l.afterMovingH.toFixed(1)} h riding, ${new Date(l.startMs + 7 * 3600e3).toISOString().slice(11, 16)} WIB${l.fromGap ? " (rec. gap)" : ""}`).join("; ") || "none"}`);
  console.log(`   flat: ${s.flatFit.interceptKmh.toFixed(1)} km/h at start, ${sgn(-s.flatFit.decayPctPerH)}/riding h; day ${s.flatDayKmh.toFixed(1)} vs night ${Number.isFinite(s.flatNightKmh) ? s.flatNightKmh.toFixed(1) : "-"} km/h (${(s.flatNightShare * 100).toFixed(0)}% of flat time at night)`);
  console.log(`   speed by grade: ${s.gradeBins.map((b) => `${Number.isFinite(b.lo) ? b.lo : "<"}..${Number.isFinite(b.hi) ? b.hi : ""}%: ${Number.isFinite(b.kmh) ? b.kmh.toFixed(1) : "-"}`).join(" | ")}`);
}

const rows: unknown[] = [];
console.log("\n== Leave-one-out: fit on the other rides, predict this one ==");
for (let k = 0; k < rides.length; k++) {
  const ride = rides[k] as Ride;
  const train = rides.filter((_, j) => j !== k);
  const p = fit(train);
  const loo = evaluate(ride, p);
  const old = evaluate(ride, OLD_DEFAULTS);
  const a = ride.stats;
  console.log(`\n-- ${ride.name} (trained on ${train.map((t) => t.name).join(", ")})`);
  console.log(`   params: flat ${p.flatSpeedKmh?.toFixed(1)} km/h (${p.basePowerW.toFixed(0)} W eq.), fatigue ${p.fatigue.toFixed(2)} %/h, climb ×${p.climb}, descent ×${p.descent} (from ±${p.thresholdPct}%), max ${p.maxKmh} km/h, stops ${p.stopMinPer100Km.toFixed(0)} min/100 km, sleep ${p.sleepAfterH.toFixed(1)} h / ${p.sleepMin.toFixed(0)} min, night ${p.nightPct.toFixed(0)}%`);
  console.log(`   actual:   moving ${h(a.movingS)}, elapsed ${h(a.elapsedS)}, long stops ${a.longStops.length}`);
  console.log(`   LOO:      moving ${h(loo.movingPredS)} (${sgn(loo.movingErrPct)}), elapsed ${h(loo.elapsedPredS)} (${sgn(loo.elapsedErrPct)}), sleeps ${loo.sleepsPred}, range ${h(loo.rangeS[0])}–${h(loo.rangeS[1])} ${loo.inRange ? "contains actual" : "MISSES actual"}`);
  console.log(`   old defaults (power 143 W): moving ${h(old.movingPredS)} (${sgn(old.movingErrPct)}), elapsed ${h(old.elapsedPredS)} (${sgn(old.elapsedErrPct)})`);
  console.log(`   grade bins actual vs LOO model: ${a.gradeBins.map((b, j) => `${Number.isFinite(b.lo) ? b.lo : "<"}..${Number.isFinite(b.hi) ? b.hi : ""}%: ${Number.isFinite(b.kmh) ? b.kmh.toFixed(1) : "-"}/${(loo.binsModel[j] ?? NaN).toFixed(1)}`).join(" | ")}`);
  rows.push({ ride: ride.name, params: p, loo, old, actual: { movingS: a.movingS, elapsedS: a.elapsedS } });
}
const allP = fit(rides);
console.log(`\n== Combined (all ${rides.length} rides) → suggested planner defaults ==`);
console.log(`   flatSpeedKmh ${allP.flatSpeedKmh?.toFixed(1)}, fatigueDecayPctPerHour ${allP.fatigue.toFixed(2)}, climbPowerPct ${(allP.climb * 100).toFixed(0)}, descentPowerPct ${(allP.descent * 100).toFixed(0)}, gradeThresholdPct ${allP.thresholdPct}, maxSpeedKmh ${allP.maxKmh}, stopMinPer100Km ${allP.stopMinPer100Km.toFixed(0)}, sleepAfterRidingHours ${allP.sleepAfterH.toFixed(1)}, sleepDurationMin ${allP.sleepMin.toFixed(0)}, nightPowerPct ${allP.nightPct.toFixed(0)}`);
for (const r of rides) {
  const e = evaluate(r, allP);
  console.log(`   in-sample ${r.name}: moving ${sgn(e.movingErrPct)}, elapsed ${sgn(e.elapsedErrPct)}, range ${e.inRange ? "contains" : "misses"} actual`);
}
report["rides"] = rides.map((r) => ({ name: r.name, stats: r.stats, ascentEngineM: r.route.ascentM }));
report["leaveOneOut"] = rows;
report["combined"] = allP;
if (values.json) writeFileSync(resolve(cwd, values.json), JSON.stringify(report, null, 2));
