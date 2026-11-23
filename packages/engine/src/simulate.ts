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
): { result: ScenarioResult; segments: SegmentResult[] } {
  const segments: SegmentResult[] = [];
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
    movingS += timeS;
    fatigueHours += timeS / 3600;
    ridingSinceSleepS += timeS;

    if (sleepEveryS > 0 && strategy.sleepDurationMin > 0 && ridingSinceSleepS >= sleepEveryS && seg.endM < route.distanceM) {
      sleepCount++;
      ridingSinceSleepS = 0;
      fatigueHours *= 1 - recovery;
    }
    if (collectSegments) {
      segments.push({ ...seg, powerW, speedKmh: v * 3.6, timeS, cumulativeMovingS: movingS });
    }
  }

  const stopTimeS = (route.distanceM / 100_000) * strategy.stopMinPer100Km * 60 * tweak.stopFactor;
  const sleepTimeS = sleepCount * strategy.sleepDurationMin * 60 * tweak.stopFactor;
  return {
    segments,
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
export function simulate(route: Route, riderInput: RiderInput, strategyInput: StrategyInput = {}): SimulationResult {
  const rider = RiderSchema.parse(riderInput);
  const strategy = StrategySchema.parse(strategyInput);
  if (route.segments.length === 0) throw new Error("Route tidak punya segmen.");

  const p = strategy.scenarioPowerPct / 100;
  const s = strategy.scenarioStopPct / 100;
  const base = runScenario(route, rider, strategy, { powerFactor: 1, stopFactor: 1 }, true);
  const optimistic = runScenario(route, rider, strategy, { powerFactor: 1 + p, stopFactor: 1 - s }, false);
  const conservative = runScenario(route, rider, strategy, { powerFactor: 1 - p, stopFactor: 1 + s }, false);

  return {
    engineVersion: ENGINE_VERSION,
    distanceM: route.distanceM,
    ascentM: route.ascentM,
    segments: base.segments,
    scenarios: { optimistic: optimistic.result, base: base.result, conservative: conservative.result },
    warnings: route.warnings,
  };
}
