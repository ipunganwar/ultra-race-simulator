// Regenerates src/__tests__/fixtures/route-checkpoints.gpx (engine tests + Playwright e2e).
import { writeFileSync } from "node:fs";
import { routeCheckpointsGpx } from "../src/__tests__/helpers";

writeFileSync(new URL("../src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url), routeCheckpointsGpx());
console.log("wrote route-checkpoints.gpx");
