import { tzOffsetMs } from "./zoned";
import { airDensity, cappedSpeedMs } from "./physics";
import type { Route, RouteSegment } from "./route";
import {
  RiderSchema,
  StrategySchema,
  type Checkpoint,
  type Rider,
  type RiderInput,
  type Strategy,
  type StrategyInput,
} from "./schemas";
import { isNight, sunTimes, type SunTimes } from "./sun";

export const ENGINE_VERSION = "0.3.0";

export type ScenarioName = "optimistic" | "base" | "conservative";
export const SCENARIO_NAMES: ScenarioName[] = ["optimistic", "base", "conservative"];

export interface SegmentResult extends RouteSegment {
  powerW: number;
  speedKmh: number;
  timeS: number;
  /** Riding time elapsed at the end of this segment (excludes stops/sleep). */
  cumulativeMovingS: number;
  /** Wall-clock time since start at the end of this segment, incl. stops and sleep so far. */
  cumulativeElapsedS: number;
  /** Dark at the start of this segment (only when a start time is known). */
  night: boolean;
}

/** Elapsed time (since start, incl. stops/sleep) when each scenario passes a distance mark. */
export interface DistanceMark {
  distM: number;
  elapsedS: Record<ScenarioName, number>;
  /** Dark when the base scenario passes here. */
  night: boolean;
}

export interface ScenarioResult {
  movingTimeS: number;
  stopTimeS: number;
  /**
   * Short-stops at checkpoints inside the route (same `inside` rule as the allowance), already
   * scaled by the scenario stop factor. `stopTimeS - checkpointStopS` is the spread remainder
   * (≥ 0; 0 when Σ checkpoint stops exceed the allowance).
   */
  checkpointStopS: number;
  sleepTimeS: number;
  totalTimeS: number;
  sleepCount: number;
  avgMovingSpeedKmh: number;
  /** Riding time in the dark. */
  nightMovingS: number;
}

export type CutoffStatus = "none" | "ok" | "tight" | "miss";

export interface CheckpointResult {
  id: string;
  name: string;
  distM: number;
  cutoffElapsedS?: number;
  arrivalS: Record<ScenarioName, number>;
  departureS: Record<ScenarioName, number>;
  /** cutoff − arrival (negative = late). Only with a cutoff. */
  slackS?: Record<ScenarioName, number>;
  status: Record<ScenarioName, CutoffStatus>;
}

export interface SleepEvent {
  distM: number;
  /** Elapsed seconds since start when this sleep begins. */
  startElapsedS: number;
  /** Sleep duration in seconds. */
  durationS: number;
  lat: number;
  lon: number;
}

export interface SimulationResult {
  engineVersion: string;
  distanceM: number;
  ascentM: number;
  /** Per-segment pacing for the base scenario. */
  segments: SegmentResult[];
  /** Sleep events for the base scenario (with route position and timing). */
  sleeps: SleepEvent[];
  scenarios: Record<ScenarioName, ScenarioResult>;
  /** Arrival marks every `markEveryM` metres plus the finish. */
  marks: DistanceMark[];
  checkpoints: CheckpointResult[];
  /** Sunrise/sunset at the start location for the solar day nearest the start (if start is known). */
  sunAtStart?: SunTimes;
  warnings: string[];
}

interface ScenarioTweak {
  powerFactor: number;
  stopFactor: number;
}

type RouteEvent =
  | { kind: "checkpoint"; distM: number; cp: Checkpoint }
  | { kind: "sleep"; distM: number; durationMin: number };

interface ScenarioRun {
  result: ScenarioResult;
  segments: SegmentResult[];
  sleeps: SleepEvent[];
  marks: { distM: number; elapsedS: number; night: boolean }[];
  checkpoints: Map<string, { arrivalS: number; departureS: number }>;
}

/** Local minute-of-day for an instant in `tz`; the UTC offset is cached per hour (DST-safe at hour granularity). */
function localMinuteFn(tz: string): (ms: number) => number {
  const cache = new Map<number, number>();
  return (ms) => {
    const hour = Math.floor(ms / 3_600_000);
    let off = cache.get(hour);
    if (off === undefined) {
      off = tzOffsetMs(hour * 3_600_000, tz);
      cache.set(hour, off);
    }
    const localMs = ms + off;
    return Math.floor((((localMs % 86_400_000) + 86_400_000) % 86_400_000) / 60_000);
  };
}

/** Events along the route, sorted by distance (stable: checkpoints before standalone sleeps at the same km). */
function routeEvents(strategy: Strategy): RouteEvent[] {
  const planned = strategy.sleepMode === "planned" || strategy.sleepMode === "both";
  const events: RouteEvent[] = strategy.checkpoints.map((cp) => ({ kind: "checkpoint", distM: cp.distM, cp }));
  if (planned) for (const s of strategy.plannedSleeps) events.push({ kind: "sleep", distM: s.distM, durationMin: s.durationMin });
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.distM - b.e.distM || a.i - b.i)
    .map(({ e }) => e);
}

/**
 * Short-stop rule (no double counting): the allowance is `stopMinPer100Km` × distance. Planned
 * checkpoint stops are taken out of that allowance; only the remainder is spread evenly over the
 * distance. Total short-stop time = max(allowance, Σ checkpoint stops). Both parts scale with the
 * scenario's stop factor. Checkpoints at km 0 or at/after the finish never add time.
 */
function runScenario(
  route: Route,
  rider: Rider,
  strategy: Strategy,
  tweak: ScenarioTweak,
  collectSegments: boolean,
  markEveryM: number,
): ScenarioRun {
  const segments: SegmentResult[] = [];
  const sleeps: SleepEvent[] = [];
  const marks: ScenarioRun["marks"] = [];
  const cpTimes: ScenarioRun["checkpoints"] = new Map();
  const events = routeEvents(strategy);
  const plannedSleepOn = strategy.sleepMode === "planned" || strategy.sleepMode === "both";
  // Clock mode without a start time can't know the local time: fall back to the interval rule.
  const clockNoStart = strategy.sleepMode === "clock" && strategy.startEpochMs === undefined;
  const intervalOn =
    (strategy.sleepMode === "interval" || strategy.sleepMode === "both" || clockNoStart) &&
    strategy.sleepAfterRidingHours > 0 &&
    strategy.sleepDurationMin > 0;
  // Events within 1 m of the start/finish count as start/finish (GPX distance is never exact).
  const inside = (d: number): boolean => d > 1 && d < route.distanceM - 1;

  const allowanceS = (route.distanceM / 100_000) * strategy.stopMinPer100Km * 60 * tweak.stopFactor;
  const cpStopsS = strategy.checkpoints.filter((c) => inside(c.distM)).reduce((a, c) => a + c.stopMin * 60 * tweak.stopFactor, 0);
  const spreadSPerM = Math.max(0, allowanceS - cpStopsS) / route.distanceM;
  const intervalSleepS = strategy.sleepDurationMin * 60 * tweak.stopFactor;
  const nightOn = strategy.nightEnabled && strategy.startEpochMs !== undefined;
  const clockOn = strategy.sleepMode === "clock" && strategy.startEpochMs !== undefined;
  const cs = strategy.clockSleep;
  const localMinOfDay = clockOn ? localMinuteFn(strategy.timeZone) : () => 0;

  let movingS = 0;
  let elapsedS = 0;
  let stopTimeS = 0;
  let sleepTimeS = 0;
  let sleepCount = 0;
  let nightMovingS = 0;
  let fatigueHours = 0; // riding hours counting toward fatigue (reduced by sleep)
  let ridingSinceSleepS = 0;
  let wokeAtElapsedS = 0;
  let nextMark = markEveryM;
  let ei = 0;
  const floor = rider.fatigueFloorPct / 100;
  const recovery = strategy.sleepFatigueRecoveryPct / 100;

  const sleep = (durationS: number, distM: number, startS: number, lat: number, lon: number): void => {
    sleepTimeS += durationS;
    sleepCount++;
    ridingSinceSleepS = 0;
    fatigueHours *= 1 - recovery;
    if (collectSegments) sleeps.push({ distM, startElapsedS: startS, durationS, lat, lon });
  };

  for (const seg of route.segments) {
    const len = seg.endM - seg.startM;
    const startElapsed = elapsedS;
    const night = nightOn && isNight((strategy.startEpochMs ?? 0) + elapsedS * 1000, seg.lat, seg.lon);

    const fatigueFactor = Math.max(floor, 1 - (rider.fatigueDecayPctPerHour / 100) * fatigueHours);
    let gradeFactor = 1;
    if (seg.gradePct >= rider.climbThresholdPct) gradeFactor = rider.climbPowerFactor;
    else if (seg.gradePct <= -rider.descentThresholdPct) gradeFactor = rider.descentPowerFactor;
    const nightFactor = night ? strategy.nightPowerFactor : 1;
    const powerW = rider.basePowerW * tweak.powerFactor * fatigueFactor * gradeFactor * nightFactor;
    const maxKmh = night ? Math.min(rider.maxSpeedKmh, strategy.nightMaxSpeedKmh) : rider.maxSpeedKmh;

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
      maxKmh,
      Math.min(rider.minSpeedKmh, maxKmh),
    );
    const timeS = len / v;
    const stopS = len * spreadSPerM;
    movingS += timeS;
    stopTimeS += stopS;
    elapsedS += timeS + stopS;
    if (night) nightMovingS += timeS;
    fatigueHours += timeS / 3600;
    ridingSinceSleepS += timeS;

    if (collectSegments) {
      segments.push({ ...seg, powerW, speedKmh: v * 3.6, timeS, cumulativeMovingS: movingS, cumulativeElapsedS: elapsedS, night });
    }
    const at = (d: number): number => startElapsed + Math.min(1, Math.max(0, (d - seg.startM) / len)) * (timeS + stopS);
    while (seg.endM >= nextMark && nextMark < route.distanceM) {
      marks.push({ distM: nextMark, elapsedS: at(nextMark), night });
      nextMark += markEveryM;
    }

    // Events inside this segment are applied at its end (position error ≤ route step).
    let addedS = 0;
    const isLast = seg === route.segments[route.segments.length - 1];
    while (ei < events.length) {
      const ev = events[ei];
      if (!ev || (ev.distM > seg.endM && !isLast)) break;
      ei++;
      const arrivalS = at(ev.distM) + addedS;
      let dwellS = 0;
      if (inside(ev.distM)) {
        if (ev.kind === "checkpoint") {
          const stop = ev.cp.stopMin * 60 * tweak.stopFactor;
          stopTimeS += stop;
          dwellS += stop;
          if (plannedSleepOn && ev.cp.sleepMin > 0) {
            const s = ev.cp.sleepMin * 60 * tweak.stopFactor;
            sleep(s, ev.distM, arrivalS + stop, seg.lat, seg.lon);
            dwellS += s;
          }
        } else {
          const s = ev.durationMin * 60 * tweak.stopFactor;
          sleep(s, ev.distM, arrivalS, seg.lat, seg.lon);
          dwellS += s;
        }
      }
      if (ev.kind === "checkpoint") cpTimes.set(ev.cp.id, { arrivalS, departureS: arrivalS + dwellS });
      addedS += dwellS;
    }
    elapsedS += addedS;

    if (intervalOn && ridingSinceSleepS >= strategy.sleepAfterRidingHours * 3600 && seg.endM < route.distanceM) {
      sleep(intervalSleepS, seg.endM, elapsedS, seg.lat, seg.lon);
      elapsedS += intervalSleepS;
    }

    if (clockOn && seg.endM < route.distanceM - 1) {
      const nowMs = (strategy.startEpochMs ?? 0) + elapsedS * 1000;
      const local = localMinOfDay(nowMs);
      const inWindow = (local - cs.windowStartMin + 1440) % 1440 < cs.windowH * 60;
      const remainingH = movingS > 0 ? (route.distanceM - seg.endM) / (seg.endM / movingS) / 3600 : Infinity;
      const due = inWindow && ridingSinceSleepS >= cs.minRidingH * 3600 && remainingH > cs.skipIfFinishWithinH;
      const safety = elapsedS - wokeAtElapsedS >= cs.maxAwakeH * 3600;
      if (due || safety) {
        const base = cs.wakeMin === null ? strategy.sleepDurationMin : (cs.wakeMin - local + 1440) % 1440;
        const durS = Math.min(cs.maxDurationMin, Math.max(cs.minDurationMin, base)) * 60 * tweak.stopFactor;
        sleep(durS, seg.endM, elapsedS, seg.lat, seg.lon);
        elapsedS += durS;
        wokeAtElapsedS = elapsedS;
      }
    }
  }
  marks.push({ distM: route.distanceM, elapsedS, night: segments.at(-1)?.night ?? false });

  return {
    segments,
    sleeps,
    marks,
    checkpoints: cpTimes,
    result: {
      movingTimeS: movingS,
      stopTimeS,
      checkpointStopS: cpStopsS,
      sleepTimeS,
      totalTimeS: elapsedS,
      sleepCount,
      avgMovingSpeedKmh: movingS > 0 ? (route.distanceM / movingS) * 3.6 : 0,
      nightMovingS,
    },
  };
}

export interface SimulateOptions {
  /** Distance between arrival marks, metres. Default 10 km. */
  markEveryM?: number;
}

/**
 * Pure, deterministic simulation. Inputs are validated with zod (throws ZodError on bad input).
 * Optimistic/base/conservative are deterministic scenarios, not statistical percentiles.
 */
export function simulate(
  route: Route,
  riderInput: RiderInput,
  strategyInput: StrategyInput = {},
  options: SimulateOptions = {},
): SimulationResult {
  const rider = RiderSchema.parse(riderInput);
  const strategy = StrategySchema.parse(strategyInput);
  if (route.segments.length === 0) throw new Error("Route tidak punya segmen.");
  const warnings = [...route.warnings];

  const ids = new Set<string>();
  for (const cp of strategy.checkpoints) {
    if (ids.has(cp.id)) throw new Error(`Checkpoint id duplikat: ${cp.id}`);
    ids.add(cp.id);
    if (cp.distM > route.distanceM) warnings.push(`Checkpoint "${cp.name}" (${(cp.distM / 1000).toFixed(1)} km) melewati finish; dianggap di finish.`);
  }
  if (strategy.nightEnabled && strategy.startEpochMs === undefined) {
    warnings.push("Waktu start belum diisi: efek riding malam tidak dihitung.");
  }
  if (strategy.sleepMode === "clock" && strategy.startEpochMs === undefined) {
    warnings.push("Mode tidur 'jam' butuh waktu start; sementara dipakai aturan interval (tiap N jam riding).");
  }
  if ((strategy.sleepMode === "planned" || strategy.sleepMode === "both") &&
      strategy.plannedSleeps.length === 0 && !strategy.checkpoints.some((c) => c.sleepMin > 0)) {
    warnings.push("Mode tidur 'planned' tapi belum ada lokasi tidur.");
  }

  const p = strategy.scenarioPowerPct / 100;
  const s = strategy.scenarioStopPct / 100;
  const markEveryM = Math.max(1000, options.markEveryM ?? 10_000);
  const runs: Record<ScenarioName, ScenarioRun> = {
    optimistic: runScenario(route, rider, strategy, { powerFactor: 1 + p, stopFactor: 1 - s }, false, markEveryM),
    base: runScenario(route, rider, strategy, { powerFactor: 1, stopFactor: 1 }, true, markEveryM),
    conservative: runScenario(route, rider, strategy, { powerFactor: 1 - p, stopFactor: 1 + s }, false, markEveryM),
  };
  const per = <T>(f: (r: ScenarioRun) => T): Record<ScenarioName, T> => ({
    optimistic: f(runs.optimistic),
    base: f(runs.base),
    conservative: f(runs.conservative),
  });

  const marks: DistanceMark[] = runs.base.marks.map((m, i) => ({
    distM: m.distM,
    elapsedS: per((r) => r.marks[i]?.elapsedS ?? NaN),
    night: m.night,
  }));

  const marginS = strategy.cutoffMarginMin * 60;
  const checkpoints: CheckpointResult[] = strategy.checkpoints
    .map((cp): CheckpointResult => {
      const arrivalS = per((r) => r.checkpoints.get(cp.id)?.arrivalS ?? NaN);
      const departureS = per((r) => r.checkpoints.get(cp.id)?.departureS ?? NaN);
      const res: CheckpointResult = {
        id: cp.id,
        name: cp.name,
        distM: Math.min(cp.distM, route.distanceM),
        arrivalS,
        departureS,
        status: per(() => "none" as CutoffStatus),
      };
      const cutoff = cp.cutoffElapsedS;
      if (cutoff !== undefined) {
        res.cutoffElapsedS = cutoff;
        const slack = per((r) => cutoff - (r.checkpoints.get(cp.id)?.arrivalS ?? NaN));
        res.slackS = slack;
        res.status = per((r) => {
          const sl = cutoff - (r.checkpoints.get(cp.id)?.arrivalS ?? NaN);
          return sl < 0 ? "miss" : sl < marginS ? "tight" : "ok";
        });
      }
      return res;
    })
    .sort((a, b) => a.distM - b.distM);

  const result: SimulationResult = {
    engineVersion: ENGINE_VERSION,
    distanceM: route.distanceM,
    ascentM: route.ascentM,
    segments: runs.base.segments,
    sleeps: runs.base.sleeps,
    scenarios: per((r) => r.result),
    marks,
    checkpoints,
    warnings,
  };
  const first = route.segments[0];
  if (strategy.startEpochMs !== undefined && first) result.sunAtStart = sunTimes(strategy.startEpochMs, first.lat, first.lon);
  return result;
}
