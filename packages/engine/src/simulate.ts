import { airDensity, cappedSpeedMs } from "./physics";
import type { Route, RouteSegment } from "./route";
import { RiderSchema, StrategySchema, type Rider, type RiderInput, type Strategy, type StrategyInput } from "./schemas";

export const ENGINE_VERSION = "0.1.0";

export type ScenarioName = "optimistic" | "base" | "conservative";

export interface SegmentResult extends RouteSegment {
  powerW: number;
  speedKmh: number;
  timeS: number;
  /** Riding time elapsed at the end of this segment (excludes stops/sleep). */
  cumulativeMovingS: number;
  /** Wall-clock time since start at the end of this segment, incl. stops and sleep so far. */
  cumulativeElapsedS: number;
}

/** Elapsed time (since start, incl. stops/sleep) when each scenario passes a distance mark. */
export interface DistanceMark {
  distM: number;
  elapsedS: Record<ScenarioName, number>;
}

export interface ScenarioResult {
  movingTimeS: number;
  stopTimeS: number;
  sleepTimeS: number;
  totalTimeS: number;
  sleepCount: number;
  avgMovingSpeedKmh: number;
}

export interface SimulationResult {
  engineVersion: string;
  distanceM: number;
  ascentM: number;
  /** Per-segment pacing for the base scenario. */
  segments: SegmentResult[];
  scenarios: Record<ScenarioName, ScenarioResult>;
  /** Arrival marks every `markEveryM` metres plus the finish. */
  marks: DistanceMark[];
  warnings: string[];
}

interface ScenarioTweak {
  powerFactor: number;
  stopFactor: number;
}

function runScenario(
  route: Route,
  rider: Rider,
  strategy: Strategy,
  tweak: ScenarioTweak,
  collectSegments: boolean,
  markEveryM: number,
): { result: ScenarioResult; segments: SegmentResult[]; marks: { distM: number; elapsedS: number }[] } {
  const segments: SegmentResult[] = [];
  const marks: { distM: number; elapsedS: number }[] = [];
  let nextMark = markEveryM;
  let elapsedS = 0;
  let stopTimeS = 0;
  // Short stops are spread evenly over distance (no fixed stop locations yet).
  const stopSPerM = (strategy.stopMinPer100Km * 60 * tweak.stopFactor) / 100_000;
  const sleepS = strategy.sleepDurationMin * 60 * tweak.stopFactor;
  let movingS = 0;
  /** Riding hours that count toward fatigue (reduced by sleep). */
  let fatigueHours = 0;
  let ridingSinceSleepS = 0;
  let sleepCount = 0;
  const sleepEveryS = strategy.sleepAfterRidingHours * 3600;
  const recovery = strategy.sleepFatigueRecoveryPct / 100;
  const floor = rider.fatigueFloorPct / 100;

  for (const seg of route.segments) {
    const fatigueFactor = Math.max(floor, 1 - (rider.fatigueDecayPctPerHour / 100) * fatigueHours);
    let gradeFactor = 1;
    if (seg.gradePct >= rider.climbThresholdPct) gradeFactor = rider.climbPowerFactor;
    else if (seg.gradePct <= -rider.descentThresholdPct) gradeFactor = rider.descentPowerFactor;
    const powerW = rider.basePowerW * tweak.powerFactor * fatigueFactor * gradeFactor;

    const v = cappedSpeedMs(
      {
        powerW,
        gradePct: seg.gradePct,
        massKg: rider.massKg,
        cdA: rider.cdA,
        crr: rider.crr,
        rho: strategy.rho ?? airDensity(seg.eleM),
        drivetrainEff: rider.drivetrainEff,
      },
      rider.maxSpeedKmh,
      rider.minSpeedKmh,
    );
    const timeS = (seg.endM - seg.startM) / v;
    const stopS = (seg.endM - seg.startM) * stopSPerM;
    movingS += timeS;
    stopTimeS += stopS;
    elapsedS += timeS + stopS;
    fatigueHours += timeS / 3600;
    ridingSinceSleepS += timeS;

    if (sleepEveryS > 0 && strategy.sleepDurationMin > 0 && ridingSinceSleepS >= sleepEveryS && seg.endM < route.distanceM) {
      sleepCount++;
      elapsedS += sleepS;
      ridingSinceSleepS = 0;
      fatigueHours *= 1 - recovery;
    }
    if (collectSegments) {
      segments.push({ ...seg, powerW, speedKmh: v * 3.6, timeS, cumulativeMovingS: movingS, cumulativeElapsedS: elapsedS });
    }
    while (seg.endM >= nextMark && nextMark < route.distanceM) {
      // Interpolate inside the segment (ignores sleep inserted at this segment's end).
      const frac = (nextMark - seg.startM) / (seg.endM - seg.startM);
      marks.push({ distM: nextMark, elapsedS: elapsedS - (1 - frac) * (timeS + stopS) });
      nextMark += markEveryM;
    }
  }
  marks.push({ distM: route.distanceM, elapsedS });

  const sleepTimeS = sleepCount * sleepS;
  return {
    segments,
    marks,
    result: {
      movingTimeS: movingS,
      stopTimeS,
      sleepTimeS,
      totalTimeS: movingS + stopTimeS + sleepTimeS,
      sleepCount,
      avgMovingSpeedKmh: movingS > 0 ? (route.distanceM / movingS) * 3.6 : 0,
    },
  };
}

/**
 * Pure, deterministic simulation. Inputs are validated with zod (throws ZodError on bad input).
 * Optimistic/base/conservative are deterministic scenarios, not statistical percentiles.
 */
export interface SimulateOptions {
  /** Distance between arrival marks, metres. Default 10 km. */
  markEveryM?: number;
}

export function simulate(
  route: Route,
  riderInput: RiderInput,
  strategyInput: StrategyInput = {},
  options: SimulateOptions = {},
): SimulationResult {
  const rider = RiderSchema.parse(riderInput);
  const strategy = StrategySchema.parse(strategyInput);
  if (route.segments.length === 0) throw new Error("Route tidak punya segmen.");

  const p = strategy.scenarioPowerPct / 100;
  const s = strategy.scenarioStopPct / 100;
  const markEveryM = Math.max(1000, options.markEveryM ?? 10_000);
  const base = runScenario(route, rider, strategy, { powerFactor: 1, stopFactor: 1 }, true, markEveryM);
  const optimistic = runScenario(route, rider, strategy, { powerFactor: 1 + p, stopFactor: 1 - s }, false, markEveryM);
  const conservative = runScenario(route, rider, strategy, { powerFactor: 1 - p, stopFactor: 1 + s }, false, markEveryM);
  const marks: DistanceMark[] = base.marks.map((m, i) => ({
    distM: m.distM,
    elapsedS: {
      optimistic: optimistic.marks[i]?.elapsedS ?? NaN,
      base: m.elapsedS,
      conservative: conservative.marks[i]?.elapsedS ?? NaN,
    },
  }));

  return {
    engineVersion: ENGINE_VERSION,
    distanceM: route.distanceM,
    ascentM: route.ascentM,
    segments: base.segments,
    scenarios: { optimistic: optimistic.result, base: base.result, conservative: conservative.result },
    marks,
    warnings: route.warnings,
  };
}
