export const G = 9.80665;
/** ISA sea-level air density, kg/m³. */
export const RHO_SEA_LEVEL = 1.225;

/** Air density from altitude using the ISA troposphere model (valid below ~11 km). */
export function airDensity(altitudeM: number): number {
  const h = Math.max(-500, Math.min(11_000, altitudeM));
  return RHO_SEA_LEVEL * Math.pow(1 - 2.25577e-5 * h, 4.2559);
}

export interface PowerModelParams {
  /** Power at the crank, W. */
  powerW: number;
  gradePct: number;
  /** Rider + bike + gear, kg. */
  massKg: number;
  /** Drag area, m². */
  cdA: number;
  /** Coefficient of rolling resistance. */
  crr: number;
  /** Air density, kg/m³. */
  rho: number;
  /** Fraction of crank power reaching the wheel (1 - drivetrain loss). */
  drivetrainEff: number;
  /** Headwind (+) / tailwind (−), m/s. Default 0. */
  windMs?: number;
}

/** Wheel power required to hold speed v (m/s), steady state (Martin et al. 1998 form). */
export function requiredWheelPower(v: number, p: Omit<PowerModelParams, "powerW" | "drivetrainEff">): number {
  const th = Math.atan(p.gradePct / 100);
  const air = v + (p.windMs ?? 0);
  const gravity = p.massKg * G * Math.sin(th) * v;
  const rolling = p.massKg * G * p.crr * Math.cos(th) * v;
  const aero = 0.5 * p.rho * p.cdA * air * Math.abs(air) * v;
  return gravity + rolling + aero;
}

/**
 * Solve steady-state speed (m/s) for a given crank power via bisection.
 * Returns 0 when the power can't even overcome resistance at walking pace on a climb
 * (callers apply a minimum speed). No speed cap here; see `cappedSpeedMs`.
 */
export function solveSpeedMs(p: PowerModelParams): number {
  const target = p.powerW * p.drivetrainEff;
  const f = (v: number): number => requiredWheelPower(v, p) - target;
  let lo = 0;
  let hi = 50; // 180 km/h: well above any real road speed
  if (f(hi) < 0) return hi;
  // f may dip below zero first on descents (gravity assists), then rises: one positive root.
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

/** Speed with rider-level safety caps applied (max descending speed, minimum speed). */
export function cappedSpeedMs(p: PowerModelParams, maxSpeedKmh: number, minSpeedKmh: number): number {
  const v = solveSpeedMs(p);
  return Math.min(maxSpeedKmh / 3.6, Math.max(minSpeedKmh / 3.6, v));
}

/** Crank power needed to hold speed v (m/s) — inverse of `solveSpeedMs`. Used by the speed-based fallback. */
export function powerForSpeedW(vMs: number, p: Omit<PowerModelParams, "powerW">): number {
  return Math.max(0, requiredWheelPower(vMs, p) / p.drivetrainEff);
}
