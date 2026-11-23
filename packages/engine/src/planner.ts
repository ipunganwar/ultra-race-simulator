import { z } from "zod";
import { RHO_SEA_LEVEL, powerForSpeedW } from "./physics";
import type { CheckpointInput, RiderInput, StrategyInput } from "./schemas";
import { hostTimeZone, isValidTimeZone, zonedLocalToEpoch } from "./zoned";

const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export const CheckpointSettingSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().trim().min(1, "Nama wajib diisi").max(80),
    km: z.number().min(0),
    stopMin: z.number().min(0).max(1440).default(0),
    /** Sleep here (used when sleep mode is "planned" or "both"). */
    sleepMin: z.number().min(0).max(1440).default(0),
    cutoffKind: z.enum(["none", "elapsed", "clock"]).default("none"),
    /** Hours after start. */
    cutoffElapsedH: z.number().min(0).max(1000).optional(),
    /** Local `YYYY-MM-DDTHH:mm` in the event time zone. */
    cutoffLocal: z.string().regex(LOCAL_DT, "Format harus YYYY-MM-DDTHH:mm").optional(),
  })
  .superRefine((c, ctx) => {
    if (c.cutoffKind === "elapsed" && c.cutoffElapsedH === undefined)
      ctx.addIssue({ code: "custom", path: ["cutoffElapsedH"], message: "Isi cutoff (jam sejak start)" });
    if (c.cutoffKind === "clock" && c.cutoffLocal === undefined)
      ctx.addIssue({ code: "custom", path: ["cutoffLocal"], message: "Isi jam cutoff" });
  });
export type CheckpointSetting = z.output<typeof CheckpointSettingSchema>;

export const PlannedSleepSettingSchema = z.object({
  km: z.number().min(0),
  durationMin: z.number().min(1).max(1440),
});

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
  sleepMode: z.enum(["interval", "planned", "both", "none"]).default("interval"),
  plannedSleeps: z.array(PlannedSleepSettingSchema).default([]),
  /** Route-specific (stored per route, see ROUTE_PLAN_KEYS). */
  checkpoints: z.array(CheckpointSettingSchema).default([]),
  nightEnabled: z.boolean().default(true),
  /** Power while dark, % of normal. PLACEHOLDER. */
  nightPowerPct: z.number().min(50).max(100).default(90),
  /** Speed cap while dark, km/h. PLACEHOLDER. */
  nightMaxSpeedKmh: z.number().min(10).max(120).default(45),
  /** Flag arrivals with less slack than this before a cutoff. */
  cutoffMarginMin: z.number().min(0).max(600).default(60),
  /** Local start date/time as `YYYY-MM-DDTHH:mm` (HTML datetime-local). Empty = not set. */
  startLocal: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/, "Format harus YYYY-MM-DDTHH:mm")
    .default(""),
  /** IANA zone of the event (start time, clock cutoffs, arrival clock times). Empty = this device's zone. */
  timeZone: z
    .string()
    .refine((tz) => tz === "" || isValidTimeZone(tz), "Time zone tidak dikenal (contoh: Asia/Jakarta)")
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

/** Converts a local `YYYY-MM-DDTHH:mm` to epoch ms. */
export type ParseLocal = (local: string) => number;
export const parseLocalHostTz: ParseLocal = (local) => new Date(local).getTime();

/** Effective event zone: the configured one, else the host's. */
export const effectiveTimeZone = (s: Pick<PlannerSettings, "timeZone">): string => s.timeZone || hostTimeZone();

// ---- Per-route plans -------------------------------------------------------------------------
/** Keys that belong to one route/event; everything else is rider-global. */
export const ROUTE_PLAN_KEYS = ["checkpoints", "plannedSleeps", "sleepMode", "startLocal", "timeZone", "cutoffMarginMin"] as const;
type PlanKey = (typeof ROUTE_PLAN_KEYS)[number];
const planMask = Object.fromEntries(ROUTE_PLAN_KEYS.map((k) => [k, true])) as { [K in PlanKey]: true };

export const RoutePlanSchema = PlannerSettingsSchema.pick(planMask);
export type RoutePlan = z.output<typeof RoutePlanSchema>;
export const GlobalSettingsSchema = PlannerSettingsSchema.omit(planMask);
export type GlobalSettings = z.output<typeof GlobalSettingsSchema>;

export function splitSettings(s: PlannerSettings): { global: GlobalSettings; plan: RoutePlan } {
  const global: Record<string, unknown> = {};
  const plan: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) ((ROUTE_PLAN_KEYS as readonly string[]).includes(k) ? plan : global)[k] = v;
  return { global: global as GlobalSettings, plan: plan as RoutePlan };
}

export const mergeSettings = (global: GlobalSettings, plan: RoutePlan): PlannerSettings => ({ ...global, ...plan });

/** A fresh plan for a newly added route; the event zone defaults to the device's zone. */
export const defaultRoutePlan = (timeZone: string = hostTimeZone()): RoutePlan => RoutePlanSchema.parse({ timeZone });

/** True if the plan carries anything the user entered (not just defaults). */
export function planHasContent(p: RoutePlan): boolean {
  return p.checkpoints.length > 0 || p.plannedSleeps.length > 0 || p.startLocal !== "" || p.sleepMode !== "interval";
}

/**
 * Migrate the v1 settings blob (everything in one localStorage object) into global settings + a
 * route plan. Invalid input yields defaults; the plan is null when it holds nothing user-entered.
 */
export function migrateLegacySettings(raw: unknown): { global: GlobalSettings; plan: RoutePlan | null } {
  const parsed = PlannerSettingsSchema.safeParse(raw);
  const { global, plan } = splitSettings(parsed.success ? parsed.data : DEFAULT_PLANNER_SETTINGS);
  return { global, plan: planHasContent(plan) ? plan : null };
}

/** Map validated planner settings to engine inputs. Clock cutoffs become "seconds after start". */
export function toSimulationInputs(
  s: PlannerSettings,
  parseLocalOverride?: ParseLocal,
): { rider: RiderInput; strategy: StrategyInput; warnings: string[] } {
  const warnings: string[] = [];
  const tz = effectiveTimeZone(s);
  const parseLocal: ParseLocal =
    parseLocalOverride ??
    ((local) => {
      const r = zonedLocalToEpoch(local, tz);
      if (r.adjusted === "gap") warnings.push(`${local.replace("T", " ")} tidak ada di ${tz} (pergantian DST); dipakai jam sesudah lompatan.`);
      if (r.adjusted === "overlap") warnings.push(`${local.replace("T", " ")} terjadi dua kali di ${tz} (DST mundur); dipakai yang pertama.`);
      return r.epochMs;
    });
  const startMs = s.startLocal ? parseLocal(s.startLocal) : NaN;
  const hasStart = Number.isFinite(startMs);

  const checkpoints: CheckpointInput[] = s.checkpoints.map((c) => {
    const cp: CheckpointInput = { id: c.id, name: c.name, distM: c.km * 1000, stopMin: c.stopMin, sleepMin: c.sleepMin };
    if (c.cutoffKind === "elapsed" && c.cutoffElapsedH !== undefined) cp.cutoffElapsedS = c.cutoffElapsedH * 3600;
    if (c.cutoffKind === "clock" && c.cutoffLocal !== undefined) {
      if (!hasStart) warnings.push(`Cutoff jam di "${c.name}" diabaikan: waktu start belum diisi.`);
      else {
        const sec = (parseLocal(c.cutoffLocal) - startMs) / 1000;
        if (sec < 0) warnings.push(`Cutoff "${c.name}" lebih awal dari start; diabaikan.`);
        else cp.cutoffElapsedS = sec;
      }
    }
    return cp;
  });

  const strategy: StrategyInput = {
    stopMinPer100Km: s.stopMinPer100Km,
    sleepAfterRidingHours: s.sleepAfterRidingHours,
    sleepDurationMin: s.sleepDurationMin,
    sleepMode: s.sleepMode,
    plannedSleeps: s.plannedSleeps.map((p) => ({ distM: p.km * 1000, durationMin: p.durationMin })),
    checkpoints,
    nightEnabled: s.nightEnabled,
    nightPowerFactor: s.nightPowerPct / 100,
    nightMaxSpeedKmh: s.nightMaxSpeedKmh,
    cutoffMarginMin: s.cutoffMarginMin,
  };
  if (hasStart) strategy.startEpochMs = startMs;

  return {
    rider: {
      massKg: s.riderMassKg + s.bikeGearMassKg,
      basePowerW: Math.max(30, basePowerFromSettings(s)),
      cdA: s.cdA,
      crr: s.crr,
      maxSpeedKmh: s.maxSpeedKmh,
      fatigueDecayPctPerHour: s.fatigueDecayPctPerHour,
    },
    strategy,
    warnings,
  };
}
