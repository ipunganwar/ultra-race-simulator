import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startInFullMode } from "./helpers";

const fx = (name: string) => fileURLToPath(new URL(`../../../packages/engine/src/__tests__/fixtures/${name}`, import.meta.url));
const GPX = fx("route-checkpoints.gpx");
const FIT = fx("ride-small.fit");
const SAMPLE_CSV = fileURLToPath(new URL("../../../docs/checkpoints-sample.csv", import.meta.url));

test("per-route plans, FIT upload, CSV import, event time zone", async ({ page }) => {
  await startInFullMode(page);
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("dialog", (d) => void d.accept());
  const rows = page.getByTestId("cp-row");
  const result = page.getByTestId("result");

  await page.goto("/");
  // Route A (GPX) with its own plan.
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(result).toContainText("60.0 km");
  await page.getByRole("button", { name: /Ambil dari waypoint GPX\/FIT \(3\)/ }).click();
  await expect(rows).toHaveCount(3);
  await page.locator('input[name="startLocal"]').fill("2026-12-01T16:00");

  // Route B (FIT, with course points) starts with an empty plan; rider settings are shared.
  await page.locator('input[name="flatSpeedKmh"]').fill("26");
  await page.getByTestId("gpx-input").setInputFiles(FIT);
  await expect(page.getByTestId("current-route")).toContainText("ride-small.fit (FIT)");
  await expect(result).toContainText(/(19|20)\.\d km/);
  await expect(rows).toHaveCount(0);
  await expect(page.locator('input[name="startLocal"]')).toHaveValue("");
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("26");
  await page.getByRole("button", { name: /Ambil dari waypoint GPX\/FIT \(2\)/ }).click();
  await expect(rows.nth(0).locator('input[name="cp-name"]')).toHaveValue("CP FIT A");
  await expect(page.getByTestId("route-row")).toHaveCount(2);

  // Back to A: its plan comes back.
  await page.getByTestId("route-row").filter({ hasText: "route-checkpoints.gpx" }).getByRole("button", { name: "Buka" }).click();
  await expect(page.getByTestId("current-route")).toContainText("route-checkpoints.gpx");
  await expect(rows).toHaveCount(3);
  await expect(page.locator('input[name="startLocal"]')).toHaveValue("2026-12-01T16:00");

  // CSV: sample (km + lat/lon + both cutoff kinds) replaces the list (confirm accepted).
  await page.locator('input[name="cp-csv"]').setInputFiles(SAMPLE_CSV);
  await expect(page.getByTestId("csv-result")).toContainText("3 checkpoint diimpor");
  await expect(rows.nth(1).locator('input[name="cp-name"]')).toHaveValue("CP2 Puncak");
  await expect(rows.nth(1).locator('input[name="cp-km"]')).toHaveValue("45");
  await expect(rows.nth(1).locator('select[name="cp-cutoffKind"]')).toHaveValue("clock");
  await expect(page.getByTestId("checkpoint-results")).toContainText("CP2 Puncak");

  // Bad CSV: row-level errors, nothing replaced.
  await page.locator('input[name="cp-csv"]').setInputFiles({
    name: "bad.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name,km,cutoff\nOK,10,\n,20,\nJauh,99,08:00\n"),
  });
  const csvErr = page.getByTestId("csv-errors");
  await expect(csvErr).toContainText("Baris 3, kolom name: nama wajib diisi");
  await expect(csvErr).toContainText("Baris 4, kolom cutoff");
  await expect(rows).toHaveCount(3);

  // Event time zone: start 16:00 in London = 23:00 in Jakarta → sun times shown in London time, all night.
  const sun = page.getByTestId("sun-at-start");
  await expect(sun).toContainText(/Terbenam 17[.:]5\d/); // default zone = browser (Asia/Jakarta)
  await page.locator('input[name="timeZone"]').fill("Mars/Base");
  await expect(page.locator('input[name="timeZone"]')).toHaveAttribute("aria-invalid", "true");
  await page.locator('input[name="timeZone"]').fill("Europe/London");
  await expect(sun).toContainText(/Terbenam 10[.:]5\d/);
  await expect(sun).toHaveAttribute("aria-label", /Europe\/London/);
  await expect(page.getByTestId("finish-eta")).toContainText("Europe/London");
  await expect(page.getByTestId("arrivals-tz")).toContainText("Europe/London");
  const chart = page.getByTestId("elevation-chart");
  // 60 km = 600 chart points; 23:00–02:00 WIB is entirely dark (engine check: 600/600, vs 92 for a 16:00 WIB start).
  await expect(chart).toHaveAttribute("data-night-points", "600");
  test.info().annotations.push({ type: "night-points-london", description: String(await chart.getAttribute("data-night-points")) });

  // Reload: last opened route + its plan (incl. zone) are restored.
  await page.reload();
  await expect(page.getByTestId("current-route")).toContainText("route-checkpoints.gpx");
  await expect(rows).toHaveCount(3);
  await expect(page.locator('input[name="timeZone"]')).toHaveValue("Europe/London");
  await expect(page.getByTestId("route-row")).toHaveCount(2);

  // Same file again → reopened, not duplicated. Delete B.
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("notice")).toContainText("sudah tersimpan");
  await expect(page.getByTestId("route-row")).toHaveCount(2);
  await page.getByTestId("route-row").filter({ hasText: "ride-small.fit" }).getByRole("button", { name: "Hapus" }).click();
  await expect(page.getByTestId("route-row")).toHaveCount(1);

  test.info().annotations.push({ type: "console-errors", description: consoleErrors.join(" | ") || "none" });
  expect(consoleErrors).toEqual([]);
});

test("migrates v1 data (settings blob with checkpoints + last GPX in IndexedDB)", async ({ page }) => {
  await startInFullMode(page);
  await page.goto("/");
  const xml = readFileSync(GPX, "utf8");
  await page.evaluate(async (gpxXml) => {
    localStorage.clear();
    localStorage.setItem(
      "urs:settings:v1",
      JSON.stringify({ schemaVersion: 1, pacingMode: "power", ftpW: 250, startLocal: "2026-12-01T06:00", checkpoints: [{ id: "old1", name: "Legacy CP", km: 12 }] }),
    );
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open("keyval-store");
      req.onerror = () => reject(new Error("open failed"));
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("keyval", "readwrite");
        const st = tx.objectStore("keyval");
        st.clear();
        st.put({ name: "lama.gpx", xml: gpxXml, savedAt: "2026-11-01T00:00:00Z" }, "urs:last-gpx");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(new Error("tx failed"));
      };
    });
  }, xml);
  await page.reload();
  await expect(page.getByTestId("notice")).toContainText("versi lama");
  await expect(page.getByTestId("current-route")).toContainText("lama.gpx");
  await expect(page.getByTestId("route-row")).toHaveCount(1);
  await expect(page.getByTestId("cp-row")).toHaveCount(1);
  await expect(page.getByTestId("cp-row").locator('input[name="cp-name"]')).toHaveValue("Legacy CP");
  await expect(page.locator('input[name="ftpW"]')).toHaveValue("250");
  await expect(page.locator('input[name="startLocal"]')).toHaveValue("2026-12-01T06:00");
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  // Old IndexedDB entry removed only after the route was written; v1 blob kept as backup.
  const leftovers = await page.evaluate(
    () =>
      new Promise<{ legacy: boolean; v1: boolean; v2: boolean }>((resolve) => {
        const req = indexedDB.open("keyval-store");
        req.onsuccess = () => {
          const g = req.result.transaction("keyval").objectStore("keyval").get("urs:last-gpx");
          g.onsuccess = () =>
            resolve({ legacy: g.result !== undefined, v1: localStorage.getItem("urs:settings:v1") !== null, v2: localStorage.getItem("urs:settings:v2") !== null });
        };
      }),
  );
  expect(leftovers).toEqual({ legacy: false, v1: true, v2: true });
});
