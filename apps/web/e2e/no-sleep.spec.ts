import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const GPX = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url));
const LINE = "Tanpa tidur, batas aman 30 jam melek nggak dipakai. Hasilnya perkiraan kasar.";
const WARN = "Kamu bakal melek lebih dari 30 jam. Makin panjang ride, makin kasar perkiraannya.";
const ERR = "Tidur harus 0 (tanpa tidur) atau 0,5–10 jam, kelipatan 0,5.";

/** Long flat route generated in the test (never data/private): `km` points 1 km apart along one meridian. */
async function longRoute(path: string, km: number): Promise<string> {
  const pts: string[] = [];
  for (let i = 0; i <= km; i++) pts.push(`<trkpt lat="${(-8 + i / 111.2).toFixed(5)}" lon="110.00000"><ele>20</ele></trkpt>`);
  await writeFile(
    path,
    `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="urs-e2e" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Panjang</name><trkseg>${pts.join("")}</trkseg></trk></gpx>`,
  );
  return path;
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

const settled = (page: Page) => expect(page.getByTestId("preview-computing")).toHaveCount(0);
const chip = (page: Page, name: string) => page.getByTestId("beginner-sleep").getByRole("radio", { name, exact: true });

async function contrast(page: Page, testId: string): Promise<number> {
  return page.getByTestId(testId).evaluate((el) => {
    const rgb = (c: string): number[] => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = (c: string): number => {
      const [r, g, b] = rgb(c).map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const bg = getComputedStyle(el).backgroundColor; // the warning has its own opaque background
    const [hi, lo] = [lum(getComputedStyle(el).color), lum(bg)].sort((a, b) => b - a);
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
  });
}

test("Tanpa tidur chip: no sleep in the result, line + perkiraan kasar, no short-sleep hint, toast, prefs restore", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  await page.locator('input[name="startLocal"]').fill("2026-12-01T18:00");
  const sleep = page.getByTestId("beginner-sleep");

  await chip(page, "Tanpa tidur").check();
  const line = page.getByTestId("beginner-no-sleep");
  await expect(line).toHaveText(LINE);
  await expect(sleep).toHaveAttribute("aria-describedby", new RegExp((await line.getAttribute("id")) ?? "missing"));
  await expect(page.getByTestId("beginner-short-sleep")).toHaveCount(0); // 0 is not a "short sleep"
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");
  await expect(page.getByTestId("beginner-manual")).toHaveCount(0);
  await settled(page);
  await expect(page.getByTestId("result-confidence")).toHaveText("perkiraan kasar");
  for (const s of ["optimistic", "base", "conservative"]) await expect(page.getByTestId(`sleep-${s}`)).toHaveCount(0);
  await expect(page.getByTestId("result").locator(".seg.sleep")).toHaveCount(0);
  await expect(page.getByTestId("awake-warning")).toHaveCount(0); // short route: never > 30 h awake

  // Toast: "tanpa tidur".
  await page.getByTestId("beginner-apply").click();
  await expect(page.getByTestId("beginner-status")).toHaveText(/^Preset dipakai: Sedang, Tidur malam, tanpa tidur\.$/);
  const stored = await page.evaluate(() => localStorage.getItem("urs:ui:v1") ?? "");
  expect(stored).toContain('"sleepHours":0');

  // Prefs: stored 0 restores the Tanpa tidur chip, not Atur sendiri.
  await page.reload();
  await expect(chip(page, "Tanpa tidur")).toBeChecked();
  await expect(chip(page, "Atur sendiri")).not.toBeChecked();
  await expect(page.getByTestId("beginner-no-sleep")).toHaveText(LINE);
  expect(errors).toEqual([]);
});

test("Atur sendiri sleep field: 0 accepted and stays in Atur sendiri; 0,3 and 11 rejected with one message", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  const panel = page.getByTestId("beginner-panel");
  await chip(page, "Atur sendiri").check();
  const hours = panel.getByLabel("Tidur per malam (jam)");
  await expect(hours).toHaveAttribute("min", "0");
  await expect(page.getByTestId("beginner-sleep-hint")).toContainText(
    "Kosong = ikut preset. 0 = tanpa tidur sama sekali. Mau tidur kalau udah ngantuk berat aja? Pilih Gas terus.",
  );

  await hours.fill("0");
  await expect(page.getByTestId("beginner-sleep-error")).toHaveCount(0);
  await expect(chip(page, "Atur sendiri")).toBeChecked(); // no jump to the Tanpa tidur chip while typing
  await expect(page.getByTestId("beginner-no-sleep")).toHaveText(LINE);
  await expect(hours).toHaveAttribute("aria-describedby", new RegExp((await page.getByTestId("beginner-no-sleep").getAttribute("id")) ?? "missing"));
  await expect(page.getByTestId("beginner-short-sleep")).toHaveCount(0);
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");

  for (const bad of ["0.3", "11"]) {
    await hours.fill(bad);
    await expect(page.getByTestId("beginner-sleep-error")).toHaveText(ERR);
    await expect(hours).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByTestId("beginner-no-sleep")).toHaveCount(0);
  }
  await hours.fill("2");
  await expect(page.getByTestId("beginner-sleep-error")).toHaveCount(0);
  await expect(page.getByTestId("beginner-short-sleep")).toBeVisible(); // real short sleep still hinted
  expect(errors).toEqual([]);
});

test("awake > 30 h warning: shown on a long route without sleep (also with Gas terus), absent with sleep; AA contrast", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const file = await longRoute(testInfo.outputPath("long-800km.gpx"), 800);
  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(file);
  await expect(page.getByTestId("result")).toContainText("800");
  await settled(page);
  const warn = page.getByTestId("awake-warning");

  // Default (Sampai pagi): the rider sleeps → no warning.
  await expect(page.getByTestId("sleep-base")).toBeVisible();
  await expect(warn).toHaveCount(0);

  // Tanpa tidur: no sleep, > 30 h awake → amber status line.
  await chip(page, "Tanpa tidur").check();
  await expect(warn).toHaveText(WARN);
  await expect(warn).toHaveAttribute("role", "status");
  await expect(page.getByTestId("sleep-base")).toHaveCount(0);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await contrast(page, "awake-warning")).toBeGreaterThanOrEqual(4.5);
  }
  await page.emulateMedia({ colorScheme: "light" });

  // Gas terus + Tanpa tidur: allowed, same line and warning.
  await page.getByTestId("beginner-panel").getByRole("radio", { name: /^Gas terus/ }).check();
  await expect(chip(page, "Tanpa tidur")).toBeChecked();
  await expect(page.getByTestId("beginner-no-sleep")).toHaveText(LINE);
  await settled(page);
  await expect(warn).toHaveText(WARN);

  // With sleep again (Gas terus 3 jam): no warning.
  await chip(page, "3 jam").check();
  await settled(page);
  await expect(warn).toHaveCount(0);

  // Applied in Lengkap: the shown run has no sleep → the warning stays.
  await chip(page, "Tanpa tidur").check();
  await page.getByTestId("beginner-apply").click();
  await page.getByRole("radio", { name: "Lengkap", exact: true }).check();
  await expect(warn).toHaveText(WARN);
  expect(errors).toEqual([]);
});
