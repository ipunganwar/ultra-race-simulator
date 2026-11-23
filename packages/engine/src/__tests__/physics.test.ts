import { describe, expect, it } from "vitest";
import { airDensity, cappedSpeedMs, requiredWheelPower, solveSpeedMs, type PowerModelParams } from "../physics";

const base: PowerModelParams = {
  powerW: 179,
  gradePct: 0,
  massKg: 83,
  cdA: 0.33,
  crr: 0.0045,
  rho: 1.204, // ~20 °C at sea level
  drivetrainEff: 0.975,
};

const kmh = (v: number): number => v * 3.6;

describe("solveSpeedMs", () => {
  it("flat: matches BikeRatio reference (83 kg, CdA 0.33, Crr 0.0045, 179 W ≈ 32.2 km/h)", () => {
    expect(kmh(solveSpeedMs(base))).toBeCloseTo(32.2, 0);
  });

  it("solution balances the power equation", () => {
    const v = solveSpeedMs(base);
    expect(requiredWheelPower(v, base)).toBeCloseTo(base.powerW * base.drivetrainEff, 6);
  });

  it("more power → faster; more mass on a climb → slower", () => {
    expect(solveSpeedMs({ ...base, powerW: 250 })).toBeGreaterThan(solveSpeedMs(base));
    const climb = { ...base, gradePct: 6 };
    expect(solveSpeedMs({ ...climb, massKg: 95 })).toBeLessThan(solveSpeedMs(climb));
  });

  it("climb 8% at 250 W, 80 kg is gravity-dominated (~11–15 km/h)", () => {
    const v = kmh(solveSpeedMs({ ...base, powerW: 250, massKg: 80, gradePct: 8 }));
    expect(v).toBeGreaterThan(11);
    expect(v).toBeLessThan(15);
  });

  it("zero power on flat → ~0 m/s (caller applies min speed)", () => {
    expect(solveSpeedMs({ ...base, powerW: 0 })).toBeLessThan(1e-6);
  });
});

describe("cappedSpeedMs", () => {
  it("descent -8% exceeds the cap uncapped, and is capped at maxSpeedKmh", () => {
    const p = { ...base, powerW: 50, gradePct: -8 };
    expect(kmh(solveSpeedMs(p))).toBeGreaterThan(60);
    expect(kmh(cappedSpeedMs(p, 60, 5))).toBeCloseTo(60, 6);
  });

  it("applies the minimum speed floor", () => {
    expect(kmh(cappedSpeedMs({ ...base, powerW: 0 }, 60, 5))).toBeCloseTo(5, 6);
  });
});

describe("airDensity", () => {
  it("is 1.225 at sea level and decreases with altitude", () => {
    expect(airDensity(0)).toBeCloseTo(1.225, 6);
    expect(airDensity(2000)).toBeLessThan(airDensity(1000));
    expect(airDensity(2000)).toBeCloseTo(1.007, 2); // ISA table value at 2,000 m
  });
});
