import { expect, test, type Locator } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { startInFullMode } from "./helpers";

const RIDE = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/ride-synthetic.gpx", import.meta.url));

/** Text once it stops changing (re-runs are debounced, and several inputs can trigger one). */
async function settled(loc: Locator): Promise<string> {
  let prev: string | null = null;
  await expect
    .poll(
      async () => {
        const t = await loc.textContent();
        const same = t === prev;
        prev = t;
        return same;
      },
      { intervals: [800], timeout: 20_000 },
    )
    .toBe(true);
  return prev ?? "";
}

test("GPX → Web Worker → result, settings validation, arrivals, persistence", async ({ page }) => {
  await startInFullMode(page);
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });

  await page.goto("/");
  await expect(page.getByTestId("empty-state")).toBeVisible();
  await page.getByTestId("gpx-input").setInputFiles(RIDE);

  // Worker round-trip produced scenario totals.
  const base = page.getByTestId("total-base");
  await expect(base).toHaveText(/^(?:\d+j \d{2}m|\d{1,2}m)$/);
  await expect(page.getByTestId("result")).toContainText("30.0 km");
  await expect(page.getByTestId("empty-state")).toHaveCount(0);
  await expect(page.getByTestId("start-needed")).toBeVisible();

  // Arrival table: durations until a start time is set, then clock times.
  const arrivals = page.getByTestId("arrivals");
  await expect(arrivals.locator("tbody tr")).toHaveCount(1); // 50 km interval → finish only
  await expect(arrivals).toContainText("+");
  await page.getByRole("combobox", { name: "Interval tabel tiba" }).selectOption("10");
  await expect(arrivals.locator("tbody tr")).toHaveCount(3);
  await page.locator('input[type="datetime-local"]').fill("2026-12-01T05:00");
  await expect(page.getByTestId("start-needed")).toHaveCount(0);
  await expect(arrivals).not.toContainText("+");
  // The start time changes night effects, so let that re-run finish first.
  const baseBefore = await settled(base);

  // Speed mode is the default (no power meter); changing flat speed re-runs the simulation in the worker.
  await expect(page.locator('input[name="ftpW"]')).toHaveCount(0);
  await page.locator('input[name="flatSpeedKmh"]').fill("28");
  await expect(base).not.toHaveText(baseBefore);
  const speedTotal = await settled(base);
  // Power mode is still available (FTP 300 × 65 % ≫ the 24–28 km/h equivalent → faster).
  await page.getByRole("combobox", { name: "Mode pacing" }).selectOption("power");
  await page.locator('input[name="ftpW"]').fill("300");
  await expect(base).not.toHaveText(speedTotal);
  await page.getByRole("combobox", { name: "Mode pacing" }).selectOption("speed");
  await expect(base).toHaveText(speedTotal);

  // Invalid input is rejected by zod and shown on the field.
  await page.locator('input[name="riderMassKg"]').fill("5");
  await expect(page.locator('input[name="riderMassKg"]')).toHaveAttribute("aria-invalid", "true");

  // Map container and chart render (map canvas needs WebGL; reported, not asserted).
  await expect(page.getByTestId("elevation-chart").locator("canvas")).toHaveCount(1);
  await expect(page.getByTestId("route-map")).toBeVisible();
  await expect(page.locator(".maplibregl-canvas")).toHaveCount(1);
  // Style load needs network access to tiles.openfreemap.org; reported, not asserted.
  await page.waitForTimeout(3000);
  const mapLoaded = await page.getByTestId("route-map").getAttribute("data-loaded");
  test.info().annotations.push({ type: "map-style-loaded", description: String(mapLoaded) });

  // Reload: settings (localStorage) and route (IndexedDB) are restored.
  await page.reload();
  await expect(page.getByTestId("total-base")).toHaveText(/^(?:\d+j \d{2}m|\d{1,2}m)$/);
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("28");

  test.info().annotations.push({ type: "console-errors", description: consoleErrors.join(" | ") || "none" });
  expect(consoleErrors.filter((e) => /worker/i.test(e))).toEqual([]);
});
