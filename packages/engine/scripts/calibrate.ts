/**
 * Calibrate speed mode (no power meter) from recorded rides, with leave-one-out back-tests.
 *   pnpm calibrate <ride1.fit|gpx> <ride2> ... [--mass 93] [--cda 0.32] [--crr 0.0045] [--long-stop 60] [--json out.json]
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
    mass: { type: "string", default: "93" },
    cda: { type: "string", default: "0.32" },
    crr: { type: "string", default: "0.0045" },
    "long-stop": { type: "string", default: "60" },
    json: { type: "string" },
    tz: { type: "string", default: "Asia/Jakarta" },
    "stop-models": { type: "boolean", default: false },
    /** With --stop-models: run only this LOO fold (0-based), or -1 for the combined fit only (for parallel runs). */
    fold: { type: "string" },
  },
});
if (positionals.length === 0) {
  console.log("Usage: pnpm calibrate <ride...> [--mass 93] [--cda 0.32] [--crr 0.0045] [--long-stop 60] [--json out.json]");
  process.exit(1);
}
const massKg = Number(values.mass);
const cdA = Number(values.cda);
const crr = Number(values.crr);
const longStopMin = Number(values["long-stop"]);
const cwd = process.env["INIT_CWD"] ?? process.cwd();
const timeZone = values.tz ?? "Asia/Jakarta";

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
  sleep?: ClockParams;
  /** Per-ride stop budget (min/100 km); overrides stopMinPer100Km. */
  stopFor?: (ride: Ride) => number;
  stopDesc?: string;
}
interface ClockParams {
  windowStartMin: number;
  minRidingH: number;
  wakeMin: number;
  skipIfFinishWithinH: number;
}
const CLOCK_FIXED = { windowH: 4, maxAwakeH: 30, minDurationMin: 180, maxDurationMin: 600 };
const powerFor = (kmh: number) => powerForSpeedW(kmh / 3.6, { gradePct: 0, massKg, cdA, crr, rho: RHO_SEA_LEVEL, drivetrainEff: 0.975 });

function run(ride: Ride, p: Params, scenarios = false) {
  const rider: RiderInput = { massKg, cdA, crr, basePowerW: p.basePowerW, fatigueDecayPctPerHour: p.fatigue, climbPowerFactor: p.climb, descentPowerFactor: p.descent, climbThresholdPct: p.thresholdPct, descentThresholdPct: p.thresholdPct, maxSpeedKmh: p.maxKmh };
  const strategy: StrategyInput = {
    stopMinPer100Km: p.stopFor ? p.stopFor(ride) : p.stopMinPer100Km,
    sleepMode: p.sleep ? "clock" : p.sleepAfterH > 0 ? "interval" : "none",
    timeZone,
    sleepAfterRidingHours: p.sleepAfterH,
    sleepDurationMin: p.sleepMin,
    nightEnabled: true,
    nightPowerFactor: p.nightPct / 100,
    nightMaxSpeedKmh: p.nightMaxKmh,
    startEpochMs: ride.stats.startMs,
  };
  if (p.sleep) strategy.clockSleep = { ...CLOCK_FIXED, ...p.sleep };
  if (!scenarios) Object.assign(strategy, { scenarioPowerPct: 0, scenarioStopPct: 0 });
  return simulate(ride.route, rider, strategy);
}

/** Model speed per grade bin (time-weighted), from simulated segments. */
function modelBins(ride: Ride, p: Params): number[] {
  const { sleep: _noSleep, stopFor: _noStops, ...noClock } = p;
  const sim = run(ride, { ...noClock, stopMinPer100Km: 0, sleepAfterH: 0 });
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

/** Σ log² of elapsed error over rides (base scenario only). */
function elapsedLoss(train: Ride[], p: Params): number {
  return train.reduce((e, r) => e + Math.log(run(r, p).scenarios.base.totalTimeS / r.stats.elapsedS) ** 2, 0);
}

/** Interval model tuned on elapsed time (for a fair comparison with the clock model, which is tuned the same way). */
function fitIntervalOnElapsed(train: Ride[], p: Params): Params {
  let best = Infinity;
  let out = p;
  for (let h = 8; h <= 16; h += 1)
    for (let m = 240; m <= 600; m += 60) {
      const q = { ...p, sleepAfterH: h, sleepMin: m };
      const e = elapsedLoss(train, q);
      if (e < best) [best, out] = [e, q];
    }
  return out;
}

function fitClock(train: Ride[], p: Params): Params {
  let best = Infinity;
  let out = p;
  for (let ws = 21 * 60; ws <= 23 * 60 + 30; ws += 30)
    for (const minRidingH of [6, 8, 10])
      for (let wake = 5 * 60; wake <= 7 * 60 + 30; wake += 30)
        for (const skip of [0, 2, 4]) {
          const q: Params = { ...p, sleep: { windowStartMin: ws, minRidingH, wakeMin: wake, skipIfFinishWithinH: skip } };
          const e = elapsedLoss(train, q);
          if (e < best) [best, out] = [e, q];
        }
  return out;
}

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const sleepDesc = (p: Params) =>
  p.sleep
    ? `clock: window ${hm(p.sleep.windowStartMin)}+${CLOCK_FIXED.windowH}h, min riding ${p.sleep.minRidingH} h, wake ${hm(p.sleep.wakeMin)} (clamp ${CLOCK_FIXED.minDurationMin}–${CLOCK_FIXED.maxDurationMin} min), push on if finish < ${p.sleep.skipIfFinishWithinH} h, safety ${CLOCK_FIXED.maxAwakeH} h awake`
    : `interval: every ${p.sleepAfterH.toFixed(1)} h riding, ${p.sleepMin.toFixed(0)} min`;

const OLD_DEFAULTS: Params = { basePowerW: 220 * 0.65, fatigue: 0.5, climb: 1.15, descent: 0.3, stopMinPer100Km: 20, sleepAfterH: 18, sleepMin: 90, nightPct: 90, nightMaxKmh: 45, thresholdPct: 2, maxKmh: 60 };

const h = (s: number) => {
  const m = Math.round(s / 60);
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
};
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
    sleepPredS: sim.scenarios.base.sleepTimeS,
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

// ---- Stop models (--stop-models) --------------------------------------------------------------
/** Stops shorter than this are "non-sleep" (short stops + daytime breaks); longer ones are sleep. */
const SLEEP_STOP_MIN = 180;
const nonSleepMin = (r: Ride) =>
  r.stats.shortStopS / 60 + r.stats.longStops.filter((l) => l.durationS < SLEEP_STOP_MIN * 60).reduce((a, l) => a + l.durationS / 60, 0);
const climbPerKm = (r: Ride) => r.route.ascentM / r.stats.distanceKm;
const per100 = (r: Ride) => (nonSleepMin(r) / r.stats.distanceKm) * 100;

/** Predicted moving hours with the given speed params (no stops/sleep), cached per ride. */
function movingHFn(p: Params): (r: Ride) => number {
  const cache = new Map<Ride, number>();
  return (r) => {
    let v = cache.get(r);
    if (v === undefined) {
      const { sleep: _s, stopFor: _f, ...q } = p;
      v = run(r, { ...q, stopMinPer100Km: 0, sleepAfterH: 0 }).scenarios.base.movingTimeS / 3600;
      cache.set(r, v);
    }
    return v;
  };
}

function stopModels(train: Ride[], p: Params): [string, Params][] {
  const km = train.reduce((a, r) => a + r.stats.distanceKm, 0);
  const ns = train.reduce((a, r) => a + nonSleepMin(r), 0);
  const perKm = (ns / km) * 100;
  // OLS of per-ride non-sleep min/100 km on climb m/km (rides weighted equally).
  const xs = train.map(climbPerKm);
  const ys = train.map(per100);
  const mx = xs.reduce((a, x) => a + x, 0) / xs.length;
  const my = ys.reduce((a, y) => a + y, 0) / ys.length;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const b = sxx > 0 ? xs.reduce((a, x, i) => a + (x - mx) * ((ys[i] ?? 0) - my), 0) / sxx : 0;
  const a0 = my - b * mx;
  const movingH = movingHFn(p);
  const rate = ns / train.reduce((a, r) => a + r.stats.movingS / 3600, 0); // min per riding hour
  return [
    ["S0 short<60 per km (current)", { ...p, stopDesc: `${p.stopMinPer100Km.toFixed(0)} min/100 km (stops < 60 min)` }],
    ["S1 non-sleep per km", { ...p, stopMinPer100Km: perKm, stopDesc: `${perKm.toFixed(0)} min/100 km (stops < ${SLEEP_STOP_MIN} min)` }],
    [
      "S2 non-sleep a+b*climb",
      { ...p, stopFor: (r) => Math.max(0, a0 + b * climbPerKm(r)), stopDesc: `${a0.toFixed(0)} ${b >= 0 ? "+" : "-"} ${Math.abs(b).toFixed(1)} x climb(m/km) min/100 km` },
    ],
    [
      "S3 non-sleep per riding hour",
      { ...p, stopFor: (r) => (rate * movingH(r)) / (r.stats.distanceKm / 100), stopDesc: `${rate.toFixed(1)} min per riding hour` },
    ],
  ];
}

if (values["stop-models"]) {
  console.log(`\n== Non-sleep stops (< ${SLEEP_STOP_MIN} min) per ride ==`);
  for (const r of rides)
    console.log(`   ${r.name}: climb ${climbPerKm(r).toFixed(2)} m/km, non-sleep stops ${per100(r).toFixed(1)} min/100 km = ${(nonSleepMin(r) / (r.stats.movingS / 3600)).toFixed(1)} min/riding h`);
  const out: Record<string, unknown>[] = [];
  const agg = new Map<string, number[]>();
  console.log("\n== Leave-one-out: stop models (each with its own clock sleep fit) ==");
  const only = values.fold === undefined ? undefined : Number(values.fold);
  for (let k = 0; k < rides.length; k++) {
    if (only !== undefined && only !== k) continue;
    const ride = rides[k] as Ride;
    const train = rides.filter((_, j) => j !== k);
    const p = fit(train);
    console.log(`\n-- ${ride.name}: actual elapsed ${h(ride.stats.elapsedS)}, non-sleep stops ${per100(ride).toFixed(0)} min/100 km`);
    const row: Record<string, unknown> = { ride: ride.name };
    for (const [label, q0] of stopModels(train, p)) {
      const q = fitClock(train, q0);
      const e = evaluate(ride, q);
      const used = q.stopFor ? q.stopFor(ride) : q.stopMinPer100Km;
      agg.set(label, [...(agg.get(label) ?? []), e.elapsedErrPct]);
      row[label] = { elapsedErrPct: e.elapsedErrPct, movingErrPct: e.movingErrPct, stopUsed: used, sleeps: e.sleepsPred, inRange: e.inRange, stop: q.stopDesc, sleep: q.sleep };
      console.log(`   ${label.padEnd(30)} elapsed ${h(e.elapsedPredS)} (${sgn(e.elapsedErrPct)}), stops used ${used.toFixed(0)} min/100 km [${q.stopDesc}], sleeps ${e.sleepsPred}, range ${e.inRange ? "contains" : "MISSES"}; ${sleepDesc(q)}`);
    }
    out.push(row);
  }
  console.log("\n== Summary (LOO elapsed error) ==");
  for (const [label, errs] of agg) {
    const mae = errs.reduce((a, x) => a + Math.abs(x), 0) / errs.length;
    const rms = Math.sqrt(errs.reduce((a, x) => a + x * x, 0) / errs.length);
    console.log(`   ${label.padEnd(30)} MAE ${mae.toFixed(1)}%  RMS ${rms.toFixed(1)}%  [${errs.map(sgn).join(", ")}]`);
  }
  const combined: Record<string, unknown> = {};
  const doCombined = only === undefined || only === -1;
  if (doCombined) console.log("\n== Combined fit (all rides) ==");
  for (const [label, q0] of doCombined ? stopModels(rides, fit(rides)) : []) {
    const q = fitClock(rides, q0);
    combined[label] = { stop: q.stopDesc, sleep: q.sleep };
    console.log(`   ${label.padEnd(30)} ${q.stopDesc}; ${sleepDesc(q)}`);
  }
  if (values.json) writeFileSync(resolve(cwd, values.json), JSON.stringify({ massKg, leaveOneOut: out, combined }, null, 2));
  process.exit(0);
}

const rows: unknown[] = [];
console.log("\n== Leave-one-out: fit on the other rides, predict this one ==");
for (let k = 0; k < rides.length; k++) {
  const ride = rides[k] as Ride;
  const train = rides.filter((_, j) => j !== k);
  const p = fit(train);
  const variants: [string, Params][] = [
    ["interval (stats, shipped)", p],
    ["interval (tuned on elapsed)", fitIntervalOnElapsed(train, p)],
    ["clock (tuned on elapsed)", fitClock(train, p)],
  ];
  const a = ride.stats;
  console.log(`\n-- ${ride.name} (trained on ${train.map((t) => t.name).join(", ")})`);
  console.log(`   params: flat ${p.flatSpeedKmh?.toFixed(1)} km/h (${p.basePowerW.toFixed(0)} W eq.), fatigue ${p.fatigue.toFixed(2)} %/h, climb ×${p.climb}, descent ×${p.descent} (from ±${p.thresholdPct}%), max ${p.maxKmh} km/h, stops ${p.stopMinPer100Km.toFixed(0)} min/100 km, night ${p.nightPct.toFixed(0)}%`);
  console.log(`   actual:   moving ${h(a.movingS)}, elapsed ${h(a.elapsedS)}, long stops ${a.longStops.length} (${h(a.longStops.reduce((x, l) => x + l.durationS, 0))})`);
  const res: Record<string, unknown> = {};
  for (const [label, q] of variants) {
    const e = evaluate(ride, q);
    res[label] = { params: q, ...e };
    console.log(`   ${label.padEnd(28)} moving ${h(e.movingPredS)} (${sgn(e.movingErrPct)}), elapsed ${h(e.elapsedPredS)} (${sgn(e.elapsedErrPct)}), sleeps ${e.sleepsPred} = ${h(e.sleepPredS)}, range ${h(e.rangeS[0])}–${h(e.rangeS[1])} ${e.inRange ? "contains" : "MISSES"} actual`);
    console.log(`   ${"".padEnd(28)} ${sleepDesc(q)}`);
  }
  const old = evaluate(ride, OLD_DEFAULTS);
  console.log(`   old defaults (power 143 W): moving ${sgn(old.movingErrPct)}, elapsed ${sgn(old.elapsedErrPct)}`);
  rows.push({ ride: ride.name, actual: { movingS: a.movingS, elapsedS: a.elapsedS }, variants: res, old });
}
const allP = fit(rides);
const allInterval = fitIntervalOnElapsed(rides, allP);
const allClock = fitClock(rides, allP);
console.log(`\n== Combined (all ${rides.length} rides) ==`);
console.log(`   flatSpeedKmh ${allP.flatSpeedKmh?.toFixed(1)}, fatigueDecayPctPerHour ${allP.fatigue.toFixed(2)}, climbPowerPct ${(allP.climb * 100).toFixed(0)}, descentPowerPct ${(allP.descent * 100).toFixed(0)}, gradeThresholdPct ${allP.thresholdPct}, maxSpeedKmh ${allP.maxKmh}, stopMinPer100Km ${allP.stopMinPer100Km.toFixed(0)}, nightPowerPct ${allP.nightPct.toFixed(0)}`);
for (const [label, q] of [["interval (stats)", allP], ["interval (tuned)", allInterval], ["clock (tuned)", allClock]] as [string, Params][]) {
  console.log(`   ${label}: ${sleepDesc(q)}`);
  for (const r of rides) {
    const e = evaluate(r, q);
    console.log(`      in-sample ${r.name}: moving ${sgn(e.movingErrPct)}, elapsed ${sgn(e.elapsedErrPct)}, sleeps ${e.sleepsPred}, range ${e.inRange ? "contains" : "misses"} actual`);
  }
}
report["rides"] = rides.map((r) => ({ name: r.name, stats: r.stats, ascentEngineM: r.route.ascentM }));
report["leaveOneOut"] = rows;
report["combined"] = { intervalStats: allP, intervalTuned: allInterval, clockTuned: allClock };
if (values.json) writeFileSync(resolve(cwd, values.json), JSON.stringify(report, null, 2));
