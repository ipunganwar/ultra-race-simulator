import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { startInFullMode } from "./helpers";

const ROUTE = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url));

test("checkpoints from waypoints + manual, cutoff warning, night segments", async ({ page }) => {
  await startInFullMode(page);
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });

  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(ROUTE);
  await expect(page.getByTestId("result")).toContainText("60.0 km");

  // Waypoints → checkpoints (far-away waypoint is skipped and reported).
  await page.getByRole("button", { name: /Ambil dari waypoint GPX\/FIT \(3\)/ }).click();
  const rows = page.getByTestId("cp-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator('input[name="cp-name"]')).toHaveValue("CP1 Bogor");
  await expect(rows.nth(1).locator('input[name="cp-km"]')).toHaveValue("45");
  await expect(page.getByTestId("skipped-waypoints")).toContainText("Jauh");
  const results = page.getByTestId("checkpoint-results");
  await expect(results).toContainText("CP2 Puncak");

  // Start 16:00 WIB (browser tz = Asia/Jakarta): sunset in Jakarta early Dec is ~17:50, so the ride runs into the dark.
  await page.locator('input[name="startLocal"]').fill("2026-12-01T16:00");
  await expect(page.getByTestId("sun-at-start")).toContainText(/Terbenam 17[.:]\d\d/);

  // Cutoff 1 h after start at CP2 (km 45) cannot be met → warning.
  await rows.nth(1).locator('select[name="cp-cutoffKind"]').selectOption("elapsed");
  await rows.nth(1).locator('input[name="cp-cutoffElapsedH"]').fill("1");
  const warning = page.getByTestId("cutoff-warning");
  await expect(warning).toContainText("CP2 Puncak");
  await expect(warning).toContainText("Perkiraan telat");

  // Manual checkpoint.
  await page.getByRole("button", { name: "+ Checkpoint" }).click();
  await expect(rows).toHaveCount(4);
  await rows.nth(3).locator('input[name="cp-name"]').fill("Manual 10K");
  await rows.nth(3).locator('input[name="cp-km"]').fill("10");
  await expect(results).toContainText("Manual 10K");
  await expect(results.locator("tbody tr").first()).toContainText("Manual 10K"); // sorted by km

  // Invalid checkpoint km is rejected on the field (and the last valid plan stays).
  await rows.nth(3).locator('input[name="cp-km"]').fill("-5");
  await expect(rows.nth(3).locator('input[name="cp-km"]')).toHaveAttribute("aria-invalid", "true");
  await rows.nth(3).locator('input[name="cp-km"]').fill("10");

  // Night segments: chart band and arrival table.
  await expect(page.getByTestId("elevation-chart")).not.toHaveAttribute("data-night-points", "0");
  await page.getByRole("combobox", { name: "Interval tabel tiba" }).selectOption("10");
  await expect(page.getByTestId("arrivals")).toContainText("malam");
  const nightAttr = await page.getByTestId("elevation-chart").getAttribute("data-night-points");
  test.info().annotations.push({ type: "night-points", description: String(nightAttr) });

  // Planned sleep at a checkpoint.
  await page.locator('select[name="sleepMode"]').selectOption("planned");
  await rows.nth(0).locator('input[name="cp-sleep"]').fill("60");
  await expect(page.getByTestId("scenarios")).toContainText("(1×)");

  // Reload: checkpoints persisted with the settings.
  await page.reload();
  await expect(page.getByTestId("cp-row")).toHaveCount(4);
  await expect(page.getByTestId("cutoff-warning")).toContainText("CP2 Puncak");

  test.info().annotations.push({ type: "console-errors", description: consoleErrors.join(" | ") || "none" });
  expect(consoleErrors).toEqual([]);
});
