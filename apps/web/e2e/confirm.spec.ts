import { expect, test, type Dialog } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { startInFullMode } from "./helpers";

const GPX = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url));

test("confirm before overwriting waypoints and settings import; reject oversized JSON", async ({ page }) => {
  await startInFullMode(page);
  const rows = page.getByTestId("cp-row");

  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");

  // First take: no checkpoints yet → no confirm dialog.
  await page.getByRole("button", { name: /Ambil dari waypoint GPX\/FIT \(3\)/ }).click();
  await expect(rows).toHaveCount(3);
  await rows.nth(0).locator('input[name="cp-name"]').fill("Manual");

  // Dismiss overwrite → keep Manual.
  page.once("dialog", (d: Dialog) => {
    expect(d.message()).toMatch(/Ganti 3 checkpoint/);
    void d.dismiss();
  });
  await page.getByRole("button", { name: /Ambil dari waypoint GPX\/FIT \(3\)/ }).click();
  await expect(rows.nth(0).locator('input[name="cp-name"]')).toHaveValue("Manual");

  // Accept overwrite → waypoint names again.
  page.once("dialog", (d: Dialog) => {
    expect(d.message()).toMatch(/Ganti 3 checkpoint/);
    void d.accept();
  });
  await page.getByRole("button", { name: /Ambil dari waypoint GPX\/FIT \(3\)/ }).click();
  await expect(rows.nth(0).locator('input[name="cp-name"]')).toHaveValue("CP1 Bogor");

  // Export/import live under "Pengaturan kalibrasi & ekspor" (closed by default).
  await page.getByTestId("advanced-settings").locator("summary").click();

  // Export current settings (flatSpeed still default), then change the field.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export settings (JSON)" }).click(),
  ]);
  const exported = await download.createReadStream().then(async (stream) => {
    const chunks: Buffer[] = [];
    for await (const c of stream!) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks);
  });
  const before = JSON.parse(exported.toString("utf8")) as { settings: { flatSpeedKmh: number } };
  await page.locator('input[name="flatSpeedKmh"]').fill("18");
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("18");

  // Dismiss import confirm → keep 18.
  page.once("dialog", (d: Dialog) => {
    expect(d.message()).toMatch(/Ganti semua settings/);
    void d.dismiss();
  });
  await page.getByTestId("settings-import").setInputFiles({
    name: "urs-settings.json",
    mimeType: "application/json",
    buffer: exported,
  });
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("18");

  // Accept import → restored exported speed.
  page.once("dialog", (d: Dialog) => {
    expect(d.message()).toMatch(/Ganti semua settings/);
    void d.accept();
  });
  await page.getByTestId("settings-import").setInputFiles({
    name: "urs-settings.json",
    mimeType: "application/json",
    buffer: exported,
  });
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue(String(before.settings.flatSpeedKmh));

  // Oversized file: rejected before read (no confirm dialog).
  let dialogs = 0;
  page.on("dialog", () => {
    dialogs += 1;
  });
  await page.getByTestId("settings-import").setInputFiles({
    name: "big.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(256 * 1024 + 1, 0x61),
  });
  await expect(page.getByTestId("error")).toContainText("maks 256 KB");
  expect(dialogs).toBe(0);
});
