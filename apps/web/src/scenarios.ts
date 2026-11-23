import type { ScenarioName } from "@urs/engine";

export const SCENARIOS: ScenarioName[] = ["optimistic", "base", "conservative"];

/** Indonesian labels for the three deterministic finish-time scenarios. */
export const SCENARIO_LABELS: Record<ScenarioName, string> = {
  optimistic: "Optimistis",
  base: "Perkiraan",
  conservative: "Konservatif",
};
