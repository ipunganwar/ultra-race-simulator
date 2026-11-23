import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { totalHoursFromStopRate, stopRateFromTotalHours } from "@urs/engine";
import { tryEngine, usableRouteKm } from "../src/engineResult";

// Unit (no page): the render-time guard and wrapper used by BeginnerPanel for per-route conversions.
test("engine wrapper: 0 km / non-finite routes are not usable; helper ZodErrors become messages, other errors rethrow", () => {
  expect(usableRouteKm(null)).toBeNull();
  expect(usableRouteKm(undefined)).toBeNull();
  expect(usableRouteKm(0)).toBeNull();
  expect(usableRouteKm(-1)).toBeNull();
  expect(usableRouteKm(Number.NaN)).toBeNull();
  expect(usableRouteKm(Number.POSITIVE_INFINITY)).toBeNull();
  expect(usableRouteKm(60)).toBe(60);

  // The engine helpers throw on a 0 km distance; the wrapper turns that into the engine's message instead of a crash.
  const hours = tryEngine(() => totalHoursFromStopRate(100, 0));
  expect(hours.ok).toBe(false);
  if (!hours.ok) expect(hours.message.length).toBeGreaterThan(0);
  expect(tryEngine(() => stopRateFromTotalHours(2, 0)).ok).toBe(false);
  expect(tryEngine(() => totalHoursFromStopRate(100, 60))).toEqual({ ok: true, value: 1 });

  expect(() =>
    tryEngine(() => {
      throw new TypeError("bug");
    }),
  ).toThrow("bug");
});

test("zero-distance route (two identical GPX points): no crash, Istirahat total disabled with the reason", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  // Generated here (never from data/private): one track with the same coordinate twice → 0 km.
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="urs-e2e" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Nol km</name><trkseg>
    <trkpt lat="-6.2000" lon="106.8166"><ele>10</ele></trkpt>
    <trkpt lat="-6.2000" lon="106.8166"><ele>10</ele></trkpt>
  </trkseg></trk>
</gpx>`;
  const file = testInfo.outputPath("zero-distance.gpx");
  await writeFile(file, gpx);

  await page.goto("/"); // Pemula
  await page.getByTestId("beginner-sleep").getByRole("radio", { name: "Atur sendiri (opsional)", exact: true }).check();
  await page.getByTestId("gpx-input").setInputFiles(file);

  // Documented behaviour: the engine's simulation rejects a 0 m route ("Panjang route 0 m.") before the panel ever
  // gets a distance, so the panel sees routeKm = null. The 0 km branch of the panel guard is covered by the unit test above.
  const panel = page.getByTestId("beginner-panel");
  await expect(page.getByTestId("error")).toHaveText("Panjang route 0 m.");
  await expect(page.getByTestId("result")).toHaveCount(0);
  await expect(panel).toBeVisible(); // the app did not crash
  const total = panel.getByLabel("Istirahat total (jam)");
  await expect(total).toBeDisabled();
  await expect(page.getByTestId("beginner-rest-total")).toContainText("Buka rute dulu");
  await expect(page.getByTestId("beginner-rest-route")).toHaveCount(0);
  await expect(total).toHaveValue("");
  // Everything else still works: Pakai applies without throwing.
  await page.getByTestId("beginner-apply").click();
  await expect(page.getByTestId("beginner-status")).toContainText("Preset dipakai");
  expect(errors).toEqual([]);
});
