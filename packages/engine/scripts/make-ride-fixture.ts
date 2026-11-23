// Regenerates src/__tests__/fixtures/ride-synthetic.gpx (used for the CLI demo).
import { writeFileSync } from "node:fs";
import { cleanHillyProfile, syntheticRideGpx } from "../src/__tests__/helpers";

const { xml, movingTimeS } = syntheticRideGpx({
  totalM: 30_000, stepM: 50, ele: cleanHillyProfile, powerW: 180, massKg: 85, cdA: 0.32, crr: 0.0045, stopAtM: 15_000, stopS: 900,
});
writeFileSync(new URL("../src/__tests__/fixtures/ride-synthetic.gpx", import.meta.url), xml);
console.log(`wrote ride-synthetic.gpx (moving ${movingTimeS.toFixed(0)} s)`);
