import { z } from "zod";
import { RHO_SEA_LEVEL, powerForSpeedW } from "./physics";
import type { RiderInput, StrategyInput } from "./schemas";

/**
 * User-facing planner settings (what the web form edits and what gets persisted/exported).
 * Defaults are TYPICAL or PLACEHOLDER values to calibrate — see schemas.ts for sources.
 */
export const PlannerSettingsSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  riderMassKg: z.number().min(30).max(200).default(70),
  /** Bike + bags + water, kg. */
  bikeGearMassKg: z.number().min(5).max(60).default(14),
  cdA: z.number().min(0.15).max(0.8).default(0.32),
  crr: z.number().min(0.001).max(0.03).default(0.0045),
  /** "power": target = FTP × %. "speed": fallback for riders without a power meter. */
  pacingMode: z.enum(["power", "speed"]).default("power"),
  ftpW: z.number().min(50).max(600).default(220),
  /** Target % of FTP for the event. Placeholder; ultra pacing is typically well below FTP. */
  targetPctFtp: z.number().min(30).max(100).default(65),
  /** Speed-mode input: speed you can hold on flat road, no wind, km/h. */
  flatSpeedKmh: z.number().min(10).max(50).default(25),
  fatigueDecayPctPerHour: z.number().min(0).max(5).default(0.5),
  stopMinPer100Km: z.number().min(0).max(240).default(20),
  /** 0 = no sleep. */
  sleepAfterRidingHours: z.number().min(0).max(72).default(18),
  sleepDurationMin: z.number().min(0).max(720).default(90),
  maxSpeedKmh: z.number().min(10).max(120).default(60),
  /** Local start date/time as `YYYY-MM-DDTHH:mm` (HTML datetime-local). Empty = not set. */
  startLocal: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/, "Format harus YYYY-MM-DDTHH:mm")
    .default(""),
});
export type PlannerSettingsInput = z.input<typeof PlannerSettingsSchema>;
export type PlannerSettings = z.output<typeof PlannerSettingsSchema>;

export const DEFAULT_PLANNER_SETTINGS: PlannerSettings = PlannerSettingsSchema.parse({});

/** Base (flat-road) power the planner will use, in watts. */
export function basePowerFromSettings(s: PlannerSettings): number {
  if (s.pacingMode === "power") return (s.ftpW * s.targetPctFtp) / 100;
  // Speed fallback: invert the physics model on flat road at sea level, no wind.
  return powerForSpeedW(s.flatSpeedKmh / 3.6, {
    gradePct: 0,
    massKg: s.riderMassKg + s.bikeGearMassKg,
    cdA: s.cdA,
    crr: s.crr,
    rho: RHO_SEA_LEVEL,
    drivetrainEff: 0.975,
  });
}

/** Map validated planner settings to engine inputs. */
export function toSimulationInputs(s: PlannerSettings): { rider: RiderInput; strategy: StrategyInput } {
  return {
    rider: {
      massKg: s.riderMassKg + s.bikeGearMassKg,
      basePowerW: Math.max(30, basePowerFromSettings(s)),
      cdA: s.cdA,
      crr: s.crr,
      maxSpeedKmh: s.maxSpeedKmh,
      fatigueDecayPctPerHour: s.fatigueDecayPctPerHour,
    },
    strategy: {
      stopMinPer100Km: s.stopMinPer100Km,
      sleepAfterRidingHours: s.sleepAfterRidingHours,
      sleepDurationMin: s.sleepDurationMin,
    },
  };
}
