import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { startInFullMode } from "./helpers";

// A duration: "3j 05m", or "21m" under an hour.
const DUR = String.raw`(?:\d+j \d{2}m|\d{1,2}m)`;
const GPX = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url));

test("result summary: finish ETA, range bar, zero parts hidden, plain-language method, fits 375px", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  await startInFullMode(page);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  const result = page.getByTestId("result");
  await expect(result).toContainText("60.0 km");

  // No start yet → hint instead of a finish time.
  await expect(page.getByTestId("finish-eta-missing")).toBeVisible();
  await expect(page.getByTestId("finish-eta")).toHaveCount(0);

  // Hero total = base scenario card total.
  const baseTotal = await page.getByTestId("total-base").textContent();
  await expect(page.getByTestId("hero-total")).toHaveText(baseTotal ?? "");

  // Range bar has a readable name with all three numbers.
  const track = page.getByTestId("range").getByRole("img");
  await expect(track).toHaveAttribute("aria-label", new RegExp(`^Skala dari 0 sampai ${DUR}\\. Paling cepat ${DUR}, perkiraan utama ${DUR}, paling lambat ${DUR}`));
  // Scale starts at 0: the band starts after the left edge (at Optimistis) and ends at the right edge (Konservatif).
  const band = await page.getByTestId("range").locator(".range-band").evaluate((el) => {
    const t = el.parentElement?.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    return t ? { left: b.left - t.left, right: t.right - b.right } : null;
  });
  expect(band?.left ?? 0).toBeGreaterThan(0);
  expect(Math.abs(band?.right ?? 99)).toBeLessThan(1);

  // Copy from UI/UX: hero label and the base scenario is called "Perkiraan".
  await expect(page.locator(".hero-label")).toContainText("Perkiraan total waktu");
  await expect(page.getByTestId("scenario-base")).toContainText("Perkiraan");
  await expect(page.getByTestId("finish-base")).toHaveCount(0);

  // Indonesian labels only; old English column names gone.
  // Lengkap mode: no Pemula plan line.
  await expect(page.getByTestId("plan-line")).toHaveCount(0);
  await expect(page.getByTestId("scenarios")).not.toContainText("Moving");
  await expect(page.getByTestId("scenario-base")).toContainText("Gowes");
  // Short stops are named apart from sleep.
  await expect(page.getByTestId("scenario-base")).toContainText("Stop pendek (di luar tidur)");
  await expect(page.locator(".legend")).toContainText("stop pendek");
  await expect(page.getByTestId("scenarios")).not.toContainText("Berhenti");

  // Sleep off → the sleep part is hidden instead of "0j 00m (0×)".
  await page.locator('select[name="sleepMode"]').selectOption("none");
  await expect(page.getByTestId("sleep-base")).toHaveCount(0);
  await expect(page.getByTestId("scenarios")).not.toContainText("(0×)");

  // Start set → finish clock time in the event zone, sun chips.
  await page.locator('input[name="startLocal"]').fill("2026-12-01T05:00");
  await expect(page.getByTestId("finish-eta")).toContainText("Des");
  await expect(page.getByTestId("finish-eta")).toContainText("Asia/Jakarta");
  await expect(page.getByTestId("sun-at-start").getByRole("listitem")).toHaveCount(2);
  // Sun chips live in the hero; every scenario card and both range ends get their own finish clock.
  await expect(page.locator(".hero").getByTestId("sun-at-start")).toBeVisible();
  for (const k of ["optimistic", "base", "conservative"]) await expect(page.getByTestId(`finish-${k}`)).toContainText(/Finish .*Des/);
  await expect(page.getByTestId("range").locator(".range-finish")).toHaveCount(2);
  await expect(track).toHaveAttribute("aria-label", /Finish antara .*Des.* dan .*Des/);

  // Methodology is collapsed; the ±% come from the engine defaults (5 % power, 25 % stops).
  const method = page.getByTestId("method");
  await expect(method).not.toHaveAttribute("open", "");
  await method.locator("summary").click();
  await expect(method).toContainText("5% lebih kuat");
  await expect(method).toContainText("25% lebih singkat");
  await expect(method).toContainText("sudah termasuk di waktu gowes");
  await expect(method).toContainText("Total = gowes + stop pendek + tidur");

  // 375px: the result section itself never scrolls sideways.
  const overflow = await result.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Desktop (1280): the right range label ("konservatif") sits fully inside the range, right-aligned.
  await page.setViewportSize({ width: 1280, height: 900 });
  const fit = await page.getByTestId("range").evaluate((fig) => {
    const end = fig.querySelector(".range-end.end");
    if (!end) return null;
    const f = fig.getBoundingClientRect();
    const e = end.getBoundingClientRect();
    return { inside: e.right <= f.right + 0.5, clipped: end.scrollWidth > end.clientWidth, align: getComputedStyle(end).textAlign };
  });
  expect(fit).toEqual({ inside: true, clipped: false, align: "right" });
  expect(await result.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

  expect(consoleErrors).toEqual([]);
});

/** WCAG contrast of an element's text against its effective background (first opaque ancestor, else the page Canvas). */
async function textContrast(page: Page, testId: string): Promise<number> {
  return page.getByTestId(testId).locator(".plan-main").evaluate((el) => {
    const rgb = (c: string): number[] => (c.match(/[\d.]+/g) ?? []).map(Number);
    const probe = document.createElement("div");
    probe.style.background = "Canvas";
    document.body.append(probe);
    let bg = getComputedStyle(probe).backgroundColor;
    probe.remove();
    for (let n: Element | null = el; n; n = n.parentElement) {
      const c = rgb(getComputedStyle(n).backgroundColor);
      if (c.length >= 3 && (c[3] ?? 1) === 1) {
        bg = getComputedStyle(n).backgroundColor;
        break;
      }
    }
    const lum = (c: string): number => {
      const [r, g, b] = rgb(c).map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const [hi, lo] = [lum(getComputedStyle(el).color), lum(bg)].sort((a, b) => b - a);
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
  });
}

test("Pemula plan line: conservative duration without start, conservative finish clock with start, readable accent", async ({ page }) => {
  await page.goto("/"); // fresh browser = Pemula
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  const plan = page.getByTestId("plan-line");

  // No start: Konservatif duration + the existing missing-start hint; inside the hero live region.
  const consTotal = (await page.getByTestId("total-conservative").textContent()) ?? "";
  await expect(plan).toContainText(`Rencanakan waktu tempuh sekitar ${consTotal} (Konservatif)`);
  await expect(page.getByTestId("finish-eta-missing")).toBeVisible();
  await expect(plan).toContainText("Waktu stop dan tidur bisa beda jauh antar ride, siapin cadangan.");
  await expect(page.locator('.hero [aria-live="polite"]').getByTestId("plan-line")).toBeVisible();
  await expect(plan).not.toContainText(/aman|pasti/i);
  await expect(plan).not.toContainText(/\)\s*\(/); // never two brackets back to back

  // Start set: the conservative finish clock (same as the Konservatif card) with the zone label.
  await page.locator('input[name="startLocal"]').fill("2026-12-01T05:00");
  // The live preview recomputes after the start changes: compare once both have settled on the same run.
  await expect(async () => {
    const consFinish = ((await page.getByTestId("finish-conservative").textContent()) ?? "").replace(/^Finish\s*/, "");
    await expect(plan).toContainText(`Rencanakan finish sekitar ${consFinish} (Konservatif)`, { timeout: 500 });
  }).toPass();

  // Accent contrast ≥ 4.5:1 in light and dark.
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await textContrast(page, "plan-line")).toBeGreaterThanOrEqual(4.5);
  }

  // 375px with the plan line: still no sideways scroll.
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.getByTestId("result").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

  // Lengkap mode: the plan line goes away.
  await page.getByRole("radio", { name: "Lengkap", exact: true }).check();
  await expect(plan).toHaveCount(0);
});
