import { z } from "zod";
import type { GpxPoint } from "./gpx";
import { RHO_SEA_LEVEL, powerForSpeedW } from "./physics";
import { buildRoute, stepDistanceM } from "./route";
import { simulate } from "./simulate";

export interface RideAnalysis {
  distanceM: number;
  elapsedTimeS: number;
  /** Sum of intervals where speed ≥ minMovingSpeedKmh. */
  movingTimeS: number;
  /** Time-weighted average power over moving time (zeros included). Undefined if no power data. */
  avgPowerW?: number;
  /** Normalized Power (30 s rolling average, 4th-power mean) over moving time. */
  normalizedPowerW?: number;
  /** Share of moving time that had a power reading, 0–1. */
  powerCoverage: number;
}

export interface AnalyzeOptions {
  /** Below this speed an interval counts as stopped (Strava cycling threshold ≈ 2 km/h). */
  minMovingSpeedKmh?: number;
  /** Intervals longer than this (seconds) are treated as recording gaps/stops rather than continuous riding. */
  maxGapS?: number;
}

/** Derive actual moving time and power stats from a recorded ride (points need timestamps). */
export function analyzeRide(points: GpxPoint[], options: AnalyzeOptions = {}): RideAnalysis {
  const minMs = (options.minMovingSpeedKmh ?? 2) / 3.6;
  const maxGapS = options.maxGapS ?? 30;
  const timed = points.filter((p): p is GpxPoint & { time: number } => p.time !== undefined);
  if (timed.length < 2) throw new Error("Ride butuh timestamp (<time>) di minimal 2 titik untuk back-test.");

  let distanceM = 0;
  let movingTimeS = 0;
  let poweredS = 0;
  let energyJ = 0;
  const perSecond: number[] = []; // 1 Hz power over moving time, for NP

  for (let i = 1; i < timed.length; i++) {
    const a = timed[i - 1];
    const b = timed[i];
    if (!a || !b) continue;
    const dt = (b.time - a.time) / 1000;
    const d = stepDistanceM(a, b);
    distanceM += d;
    if (dt <= 0 || dt > maxGapS || d / dt < minMs) continue;
    movingTimeS += dt;
    if (b.powerW !== undefined) {
      poweredS += dt;
      energyJ += b.powerW * dt;
      for (let k = 0; k < Math.round(dt); k++) perSecond.push(b.powerW);
    }
  }

  const first = timed[0];
  const last = timed[timed.length - 1];
  const result: RideAnalysis = {
    distanceM,
    elapsedTimeS: first && last ? (last.time - first.time) / 1000 : 0,
    movingTimeS,
    powerCoverage: movingTimeS > 0 ? poweredS / movingTimeS : 0,
  };
  if (poweredS > 0) {
    result.avgPowerW = energyJ / poweredS;
    result.normalizedPowerW = normalizedPower(perSecond);
  }
  return result;
}

/** Coggan-style NP: 30 s rolling mean, raised to 4th power, averaged, 4th root. */
export function normalizedPower(perSecond: number[]): number {
  if (perSecond.length === 0) return 0;
  const w = Math.min(30, perSecond.length);
  let sum = 0;
  for (let i = 0; i < w; i++) sum += perSecond[i] ?? 0;
  let acc = 0;
  let n = 0;
  for (let i = w; i <= perSecond.length; i++) {
    acc += (sum / w) ** 4;
    n++;
    if (i < perSecond.length) sum += (perSecond[i] ?? 0) - (perSecond[i - w] ?? 0);
  }
  return (acc / n) ** 0.25;
}

export const BacktestOptionsSchema = z.object({
  massKg: z.number().min(30).max(250),
  cdA: z.number().min(0.15).max(0.8).default(0.32),
  crr: z.number().min(0.001).max(0.03).default(0.0045),
  maxSpeedKmh: z.number().min(10).max(120).default(60),
  powerSource: z.enum(["avg", "np"]).default("avg"),
  /** Override power (W). */
  powerW: z.number().min(30).max(600).optional(),
  /**
   * Speed mode (no power meter): base power = power needed for this flat-road speed with the given
   * mass/CdA/Crr. Takes precedence over file power when set.
   */
  flatSpeedKmh: z.number().min(10).max(50).optional(),
  fatigueDecayPctPerHour: z.number().min(0).max(5).default(0),
  climbPowerFactor: z.number().min(0.5).max(2).default(1),
  descentPowerFactor: z.number().min(0).max(1).default(1),
  /** Climb/descent factors apply from ±this grade (engine default 2). */
  gradeThresholdPct: z.number().min(0).max(10).default(2),
  minMovingSpeedKmh: z.number().min(0.5).max(10).default(3),
  /** When set, also predict elapsed time (stops + interval sleep + night) and compare. */
  stops: z
    .object({
      stopMinPer100Km: z.number().min(0).max(600),
      sleepAfterRidingHours: z.number().min(0).max(72),
      sleepDurationMin: z.number().min(0).max(1440),
      nightPowerPct: z.number().min(50).max(100).default(100),
      nightMaxSpeedKmh: z.number().min(10).max(120).default(120),
    })
    .optional(),
});
export type BacktestOptions = z.input<typeof BacktestOptionsSchema>;

export interface BacktestResult {
  analysis: RideAnalysis;
  powerUsedW: number;
  powerSource: "avg" | "np" | "override" | "speed";
  predictedMovingTimeS: number;
  /** Only with `stops`. */
  predictedElapsedS?: number;
  actualElapsedS: number;
  elapsedErrorPct?: number;
  actualMovingTimeS: number;
  /** (predicted − actual) / actual × 100. Negative = model too optimistic. */
  errorPct: number;
}

/**
 * Back-test the physics model on a recorded ride: simulate the same route at the ride's
 * constant average (or normalized) power, with no fatigue/stops/sleep, and compare moving time.
 * This isolates the speed model (CdA/Crr/mass/smoothing); stop and fatigue models need separate checks.
 */
export function backtestRide(points: GpxPoint[], options: BacktestOptions): BacktestResult {
  const o = BacktestOptionsSchema.parse(options);
  const analysis = analyzeRide(points, { minMovingSpeedKmh: o.minMovingSpeedKmh });
  let powerUsedW: number;
  let powerSource: BacktestResult["powerSource"];
  if (o.flatSpeedKmh !== undefined) {
    powerUsedW = powerForSpeedW(o.flatSpeedKmh / 3.6, { gradePct: 0, massKg: o.massKg, cdA: o.cdA, crr: o.crr, rho: RHO_SEA_LEVEL, drivetrainEff: 0.975 });
    powerSource = "speed";
  } else if (o.powerW !== undefined) {
    powerUsedW = o.powerW;
    powerSource = "override";
  } else {
    const p = o.powerSource === "np" ? analysis.normalizedPowerW : analysis.avgPowerW;
    if (p === undefined) throw new Error("File tidak punya data power; pakai --flat-speed <km/h> (speed mode) atau --power <W>.");
    powerUsedW = p;
    powerSource = o.powerSource;
  }
  const route = buildRoute(points);
  const sim = simulate(
    route,
    {
      massKg: o.massKg,
      basePowerW: Math.max(30, powerUsedW),
      cdA: o.cdA,
      crr: o.crr,
      maxSpeedKmh: o.maxSpeedKmh,
      climbPowerFactor: o.climbPowerFactor,
      descentPowerFactor: o.descentPowerFactor,
      climbThresholdPct: o.gradeThresholdPct,
      descentThresholdPct: o.gradeThresholdPct,
      fatigueDecayPctPerHour: o.fatigueDecayPctPerHour,
    },
    o.stops
      ? {
          stopMinPer100Km: o.stops.stopMinPer100Km,
          sleepMode: o.stops.sleepAfterRidingHours > 0 ? "interval" : "none",
          sleepAfterRidingHours: o.stops.sleepAfterRidingHours,
          sleepDurationMin: o.stops.sleepDurationMin,
          nightEnabled: true,
          nightPowerFactor: o.stops.nightPowerPct / 100,
          nightMaxSpeedKmh: o.stops.nightMaxSpeedKmh,
          startEpochMs: points.find((p) => p.time !== undefined)?.time ?? 0,
          scenarioPowerPct: 0,
          scenarioStopPct: 0,
        }
      : { stopMinPer100Km: 0, sleepAfterRidingHours: 0, nightEnabled: false, scenarioPowerPct: 0, scenarioStopPct: 0 },
  );
  const predicted = sim.scenarios.base.movingTimeS;
  const result: BacktestResult = {
    analysis,
    powerUsedW,
    powerSource,
    predictedMovingTimeS: predicted,
    actualMovingTimeS: analysis.movingTimeS,
    errorPct: ((predicted - analysis.movingTimeS) / analysis.movingTimeS) * 100,
    actualElapsedS: analysis.elapsedTimeS,
  };
  if (o.stops) {
    result.predictedElapsedS = sim.scenarios.base.totalTimeS;
    result.elapsedErrorPct = ((sim.scenarios.base.totalTimeS - analysis.elapsedTimeS) / analysis.elapsedTimeS) * 100;
  }
  return result;
}
