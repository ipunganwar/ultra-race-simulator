import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const GPX = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url));

test("clock sleep mode: needs a start, sleeps in the local window, wake/fixed duration, persists", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  const baseRow = page.getByTestId("scenarios").locator("tr", { has: page.getByTestId("total-base") });

  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  // Slow rider so the 60 km route reaches the evening window.
  await page.locator('input[name="flatSpeedKmh"]').fill("10");

  await page.locator('select[name="sleepMode"]').selectOption("clock");
  await expect(page.locator('input[name="clockSleepStart"]')).toHaveValue("22:00");
  await expect(page.locator('input[name="clockWake"]')).toHaveValue("06:30");
  await expect(page.locator('input[name="sleepAfterRidingHours"]')).toHaveCount(0);
  // No start time → no sleep, with a hint.
  await expect(page.getByTestId("clock-needs-start")).toBeVisible();
  await expect(baseRow).toContainText("(0×)");

  await page.locator('input[name="startLocal"]').fill("2026-12-01T18:00");
  await page.locator('input[name="clockSleepStart"]').fill("19:00");
  await page.locator('input[name="clockMinRidingH"]').fill("0.5");
  await page.locator('input[name="clockSkipIfFinishWithinH"]').fill("0");
  await expect(page.getByTestId("clock-needs-start")).toHaveCount(0);
  // ~19:00 → wake 06:30 is > 10 h, so the 600 min max applies.
  await expect(baseRow).toContainText("10j 00m (1×)");

  // Empty wake time = fixed duration (sleepDurationMin), still clamped to min 180.
  await page.locator('input[name="clockWake"]').fill("");
  await expect(page.locator('input[name="sleepDurationMin"]')).toBeVisible();
  await page.locator('input[name="sleepDurationMin"]').fill("240");
  await expect(baseRow).toContainText("4j 00m (1×)");

  // Persists (mode per route, clock params global).
  await page.reload();
  await expect(page.locator('select[name="sleepMode"]')).toHaveValue("clock");
  await expect(page.locator('input[name="clockSleepStart"]')).toHaveValue("19:00");
  await expect(page.locator('input[name="clockWake"]')).toHaveValue("");
  await expect(baseRow).toContainText("4j 00m (1×)");
  expect(consoleErrors).toEqual([]);
});
