import type { PlannerSettings } from "@urs/engine";

export type NonNumericKey =
  | "pacingMode"
  | "startLocal"
  | "timeZone"
  | "schemaVersion"
  | "sleepMode"
  | "plannedSleeps"
  | "checkpoints"
  | "nightEnabled"
  | "clockSleepStart"
  | "clockWake";
export type NumericKey = Exclude<keyof PlannerSettings, NonNumericKey>;
export type SleepMode = PlannerSettings["sleepMode"];
export type CutoffKind = PlannerSettings["checkpoints"][number]["cutoffKind"];

export interface FieldSpec {
  key: NumericKey;
  label: string;
  step: number;
  hint?: string;
  show?: (d: Draft) => boolean;
}

export interface CpDraft {
  id: string;
  name: string;
  km: string;
  stopMin: string;
  sleepMin: string;
  cutoffKind: CutoffKind;
  cutoffElapsedH: string;
  cutoffLocal: string;
}

export interface SleepDraft {
  key: string;
  km: string;
  durationMin: string;
}

export interface Draft {
  num: Record<NumericKey, string>;
  pacingMode: PlannerSettings["pacingMode"];
  startLocal: string;
  timeZone: string;
  sleepMode: SleepMode;
  clockSleepStart: string;
  clockWake: string;
  nightEnabled: boolean;
  checkpoints: CpDraft[];
  plannedSleeps: SleepDraft[];
}

export const usesInterval = (d: Draft): boolean => d.sleepMode === "interval" || d.sleepMode === "both";
export const usesClock = (d: Draft): boolean => d.sleepMode === "clock";
/** Interval rule in use: interval/both, or clock mode without a start time (engine fallback). */
export const intervalRuleOn = (d: Draft): boolean => usesInterval(d) || (usesClock(d) && d.startLocal === "");
export const SLEEP_MODES: readonly SleepMode[] = ["interval", "planned", "both", "clock", "none"];

export const RIDER_BASIC_FIELDS: FieldSpec[] = [
  { key: "riderMassKg", label: "Massa rider (kg)", step: 0.5, hint: "kamu: 82" },
  { key: "bikeGearMassKg", label: "Sepeda (kg)", step: 0.5, hint: "kamu: ~11" },
  { key: "luggageKg", label: "Bawaan: tas, air, makanan (kg)", step: 0.5, hint: "placeholder 0, belum diketahui" },
  { key: "flatSpeedKmh", label: "Speed datar di awal (km/h)", step: 0.5, hint: "kalibrasi: 24", show: (d) => d.pacingMode === "speed" },
  { key: "ftpW", label: "FTP (W)", step: 1, show: (d) => d.pacingMode === "power" },
  { key: "targetPctFtp", label: "Target % FTP", step: 1, hint: "placeholder", show: (d) => d.pacingMode === "power" },
];

export const RIDER_ADVANCED_FIELDS: FieldSpec[] = [
  { key: "cdA", label: "CdA (m²)", step: 0.005, hint: "typical 0.25–0.33" },
  { key: "crr", label: "Crr", step: 0.0005, hint: "typical 0.004–0.005" },
  { key: "fatigueDecayPctPerHour", label: "Fatigue (%/jam riding)", step: 0.1, hint: "kalibrasi: 1.8" },
  { key: "climbPowerPct", label: "Power tanjakan (% base)", step: 5, hint: "kalibrasi: 160" },
  { key: "descentPowerPct", label: "Power turunan (% base)", step: 5, hint: "kalibrasi: 10" },
  { key: "gradeThresholdPct", label: "Mulai tanjakan/turunan (± %)", step: 0.5, hint: "kalibrasi: 1" },
  { key: "maxSpeedKmh", label: "Max speed (km/h)", step: 1, hint: "kalibrasi: 30 (ngerem di turunan)" },
];

export const STOP_ADVANCED_FIELDS: FieldSpec[] = [
  { key: "stopMinPer100Km", label: "Stop pendek (menit/100 km)", step: 1, hint: "kalibrasi: 130; stop checkpoint ikut dihitung" },
  { key: "sleepAfterRidingHours", label: "Tidur tiap (jam riding)", step: 1, hint: "kalibrasi: 11", show: intervalRuleOn },
  {
    key: "sleepDurationMin",
    label: "Durasi tidur interval (menit)",
    step: 5,
    hint: "kalibrasi: 465; mode jam: dipakai kalau jam bangun kosong",
    show: (d) => intervalRuleOn(d) || (usesClock(d) && d.clockWake === ""),
  },
  { key: "clockMinRidingH", label: "Min. riding sebelum tidur (jam)", step: 0.5, hint: "kalibrasi: 6 (lemah)", show: usesClock },
  { key: "clockWindowH", label: "Jendela tidur (jam)", step: 0.5, hint: "placeholder: 4", show: usesClock },
  { key: "sleepMinDurationMin", label: "Durasi tidur min (menit)", step: 15, hint: "placeholder: 180", show: usesClock },
  { key: "sleepMaxDurationMin", label: "Durasi tidur max (menit)", step: 15, hint: "placeholder: 600", show: usesClock },
  { key: "clockMaxAwakeH", label: "Paksa tidur setelah melek (jam)", step: 1, hint: "safety, placeholder: 30", show: usesClock },
  { key: "clockSkipIfFinishWithinH", label: "Gas terus kalau finish < (jam)", step: 0.5, hint: "kalibrasi: 0", show: usesClock },
  { key: "cutoffMarginMin", label: "Margin cutoff (menit)", step: 5, hint: "di bawah ini = tipis" },
];

export const NIGHT_FIELDS: FieldSpec[] = [
  { key: "nightPowerPct", label: "Power malam (% normal)", step: 1, hint: "kalibrasi: 89" },
  { key: "nightMaxSpeedKmh", label: "Max speed malam (km/h)", step: 1, hint: "placeholder" },
];

export const ALL_FIELDS = [...RIDER_BASIC_FIELDS, ...RIDER_ADVANCED_FIELDS, ...STOP_ADVANCED_FIELDS, ...NIGHT_FIELDS];

export const ZONES: string[] = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
})();

let seq = 0;
export const newDraftId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function toDraft(s: PlannerSettings): Draft {
  const num = {} as Record<NumericKey, string>;
  for (const f of ALL_FIELDS) num[f.key] = String(s[f.key]);
  return {
    num,
    pacingMode: s.pacingMode,
    startLocal: s.startLocal,
    timeZone: s.timeZone,
    sleepMode: s.sleepMode,
    clockSleepStart: s.clockSleepStart,
    clockWake: s.clockWake,
    nightEnabled: s.nightEnabled,
    checkpoints: s.checkpoints.map((c) => ({
      id: c.id,
      name: c.name,
      km: String(c.km),
      stopMin: String(c.stopMin),
      sleepMin: String(c.sleepMin),
      cutoffKind: c.cutoffKind,
      cutoffElapsedH: c.cutoffElapsedH === undefined ? "" : String(c.cutoffElapsedH),
      cutoffLocal: c.cutoffLocal ?? "",
    })),
    plannedSleeps: s.plannedSleeps.map((p) => ({ key: newDraftId("sl"), km: String(p.km), durationMin: String(p.durationMin) })),
  };
}

const optNum = (s: string): number | undefined => (s.trim() === "" ? undefined : Number(s));

export function toCandidate(d: Draft, base: PlannerSettings): Record<string, unknown> {
  const c: Record<string, unknown> = {
    ...base,
    pacingMode: d.pacingMode,
    startLocal: d.startLocal,
    timeZone: d.timeZone.trim(),
    sleepMode: d.sleepMode,
    clockSleepStart: d.clockSleepStart,
    clockWake: d.clockWake,
    nightEnabled: d.nightEnabled,
    checkpoints: d.checkpoints.map((cp) => ({
      id: cp.id,
      name: cp.name,
      km: optNum(cp.km),
      stopMin: optNum(cp.stopMin),
      sleepMin: optNum(cp.sleepMin),
      cutoffKind: cp.cutoffKind,
      cutoffElapsedH: cp.cutoffKind === "elapsed" ? optNum(cp.cutoffElapsedH) : undefined,
      cutoffLocal: cp.cutoffKind === "clock" && cp.cutoffLocal ? cp.cutoffLocal : undefined,
    })),
    plannedSleeps: d.plannedSleeps.map((p) => ({ km: optNum(p.km), durationMin: optNum(p.durationMin) })),
  };
  for (const f of ALL_FIELDS) c[f.key] = optNum(d.num[f.key]);
  return c;
}
