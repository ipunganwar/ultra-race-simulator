import { z } from "zod";

// NOTE: every default below is a TYPICAL or PLACEHOLDER value to be calibrated per rider.
// Sources for typical values are listed in README / architecture page:
//  - CdA hoods ≈ 0.32–0.33 m² (Jeukendrup, via omnicalculator; BikeRatio)
//  - Crr smooth asphalt ≈ 0.004–0.005 (omnicalculator, AnalyticCycling)
//  - drivetrain loss 2.5% (Martin et al. 1998, via BikeRatio)
// Fatigue, stop and sleep defaults are PLACEHOLDERS with no literature backing for a given rider.

export const RiderSchema = z.object({
  /** Rider + bike + gear, kg. */
  massKg: z.number().min(30).max(250),
  /** Sustainable base power for the event, W (at the crank). */
  basePowerW: z.number().min(30).max(600),
  cdA: z.number().min(0.15).max(0.8).default(0.32),
  crr: z.number().min(0.001).max(0.03).default(0.0045),
  drivetrainEff: z.number().min(0.85).max(1).default(0.975),
  /** Multiplier on power when grade ≥ climbThresholdPct (placeholder). */
  climbPowerFactor: z.number().min(0.5).max(2).default(1.15),
  climbThresholdPct: z.number().min(0).max(10).default(2),
  /** Multiplier on power when grade ≤ -descentThresholdPct (placeholder: soft-pedal / coast). */
  descentPowerFactor: z.number().min(0).max(1).default(0.3),
  descentThresholdPct: z.number().min(0).max(10).default(2),
  /** Safety cap on speed (mainly descents), km/h. User setting. */
  maxSpeedKmh: z.number().min(10).max(120).default(60),
  /** Floor speed (very steep climbs / walking), km/h. Placeholder. */
  minSpeedKmh: z.number().min(1).max(15).default(5),
  /** Linear power decay per riding hour, % of base (placeholder; studies show decline is real but rider-specific). */
  fatigueDecayPctPerHour: z.number().min(0).max(5).default(0.5),
  /** Power never drops below this % of base. Placeholder. */
  fatigueFloorPct: z.number().min(30).max(100).default(70),
});
export type RiderInput = z.input<typeof RiderSchema>;
export type Rider = z.output<typeof RiderSchema>;

export const CheckpointSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  distM: z.number().min(0),
  /** Planned stop at this checkpoint, minutes. Counts toward the short-stop allowance (see simulate.ts). */
  stopMin: z.number().min(0).max(1440).default(0),
  /** Planned sleep here, minutes (used when sleepMode is "planned" or "both"). */
  sleepMin: z.number().min(0).max(1440).default(0),
  /** Cutoff as seconds after start (clock cutoffs are converted by the planner). */
  cutoffElapsedS: z.number().min(0).optional(),
});
export type CheckpointInput = z.input<typeof CheckpointSchema>;
export type Checkpoint = z.output<typeof CheckpointSchema>;

export const PlannedSleepSchema = z.object({
  distM: z.number().min(0),
  durationMin: z.number().min(1).max(1440),
});

export const StrategySchema = z.object({
  /** Short stops (resupply, toilet, mechanicals), minutes per 100 km. Placeholder. */
  stopMinPer100Km: z.number().min(0).max(600).default(20),
  /** Sleep after this many riding hours since last sleep (0 = no sleep). Placeholder. */
  sleepAfterRidingHours: z.number().min(0).max(72).default(18),
  sleepDurationMin: z.number().min(0).max(720).default(90),
  /** Share of accumulated fatigue removed by one sleep, %. Placeholder. */
  sleepFatigueRecoveryPct: z.number().min(0).max(100).default(50),
  /** Scenario spread: ± % on base power (optimistic +, conservative −). */
  scenarioPowerPct: z.number().min(0).max(30).default(5),
  /** Scenario spread: ± % on stop and sleep time (optimistic −, conservative +). */
  scenarioStopPct: z.number().min(0).max(100).default(25),
  /** Air density override, kg/m³. If omitted, derived from altitude (ISA). */
  rho: z.number().min(0.5).max(1.5).optional(),
  /**
   * Sleep mode: "interval" = every sleepAfterRidingHours; "planned" = at plannedSleeps + checkpoint sleepMin;
   * "both" = planned sleeps, plus interval sleep if riding that long since the last sleep;
   * "clock" = sleep when the local event time is inside a nightly window (see clockSleep); "none".
   */
  sleepMode: z.enum(["interval", "planned", "both", "clock", "none"]).default("interval"),
  /** Parameters for sleepMode "clock". Times are minutes after local midnight in `timeZone`. */
  clockSleep: z
    .object({
      /** Window opens at this local time (1380 = 23:00). CALIBRATED (4 rides, grid 21:00–23:30). */
      windowStartMin: z.number().int().min(0).max(1439).default(1380),
      /** Window length, hours (22:30 + 4 h → until 02:30). */
      windowH: z.number().min(0.5).max(12).default(4),
      /** Only sleep in the window after at least this much riding since start / last sleep. */
      minRidingH: z.number().min(0).max(48).default(6), // CALIBRATED: 6 = lowest grid value (weakly identified)
      /** Safety: sleep anyway once awake (elapsed since start / last wake) this long. */
      maxAwakeH: z.number().min(1).max(96).default(30),
      /** Wake at this local time (duration = until then, clamped). Null = fixed `sleepDurationMin`. */
      wakeMin: z.number().int().min(0).max(1439).nullable().default(300), // CALIBRATED: 05:00 (earliest searched)
      minDurationMin: z.number().min(0).max(1440).default(180), // PLACEHOLDER (fixed during calibration)
      maxDurationMin: z.number().min(0).max(1440).default(600), // PLACEHOLDER (fixed during calibration)
      /** Push on instead of sleeping in the window if the finish is estimated within this many riding hours. */
      skipIfFinishWithinH: z.number().min(0).max(24).default(0), // CALIBRATED (4 rides)
    })
    .default({ windowStartMin: 1380, windowH: 4, minRidingH: 6, maxAwakeH: 30, wakeMin: 300, minDurationMin: 180, maxDurationMin: 600, skipIfFinishWithinH: 0 }),
  /** IANA zone for local clock rules (clock sleep). */
  timeZone: z.string().default("UTC"),
  plannedSleeps: z.array(PlannedSleepSchema).default([]),
  checkpoints: z.array(CheckpointSchema).default([]),
  /** Start instant (UTC epoch ms). Needed for night riding; without it night effects are off. */
  startEpochMs: z.number().optional(),
  nightEnabled: z.boolean().default(true),
  /** Power multiplier while it's dark. PLACEHOLDER. */
  nightPowerFactor: z.number().min(0.5).max(1).default(0.9),
  /** Speed cap while it's dark (mainly descents), km/h. PLACEHOLDER. */
  nightMaxSpeedKmh: z.number().min(10).max(120).default(45),
  /** Arrivals with less slack than this before a cutoff are flagged "tight". */
  cutoffMarginMin: z.number().min(0).max(600).default(60),
});
export type StrategyInput = z.input<typeof StrategySchema>;
export type Strategy = z.output<typeof StrategySchema>;
