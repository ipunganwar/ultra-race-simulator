import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const GPX = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url));

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function openRoute(page: Page): Promise<void> {
  await page.goto("/"); // fresh browser = Pemula
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
}

const radio = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const speedManualChip = (page: Page) => page.getByTestId("beginner-level").getByRole("radio", { name: /^Atur sendiri/ });
const settled = (page: Page) => expect(page.getByTestId("preview-computing")).toHaveCount(0);

async function storedApplied(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem("urs:ui:v1");
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (typeof parsed !== "object" || parsed === null || !("applied" in parsed)) return null;
    const applied: unknown = parsed.applied;
    return typeof applied === "object" && applied !== null ? { ...applied } : null;
  });
}

test("Pemula live preview: recomputes without Pakai, shared settings and Lengkap unchanged until Pakai; hero with/without start", async ({ page }) => {
  const errors = watchErrors(page);
  await openRoute(page);
  const panel = page.getByTestId("beginner-panel");

  // No start: big duration + missing-start hint; Konservatif plan line kept.
  await expect(page.locator(".hero-label")).toContainText("Perkiraan total waktu");
  await expect(page.getByTestId("finish-eta-missing")).toBeVisible();
  await expect(page.getByTestId("plan-line")).toContainText("(Konservatif)");

  // Start: big "Finish sekitar <clock>", the total as a smaller line.
  await page.locator('input[name="startLocal"]').fill("2026-12-01T05:00");
  await expect(page.locator(".hero-label")).toContainText("Finish sekitar");
  const eta = page.getByTestId("finish-eta");
  await expect(eta).toHaveClass(/hero-clock/);
  await expect(eta).toContainText("Des");
  await expect(eta).toContainText("Asia/Jakarta");
  await expect(async () => {
    const base = (await page.getByTestId("total-base").textContent()) ?? "x";
    await expect(page.getByTestId("hero-total")).toHaveText(base, { timeout: 500 });
  }).toPass();
  await expect(page.getByTestId("plan-line")).toContainText(/Rencanakan finish sekitar .+ \(Konservatif\)/);
  await expect(page.getByTestId("plan-line")).not.toContainText("Asia/Jakarta");
  await settled(page);
  const etaBefore = (await eta.textContent()) ?? "";
  const totalBefore = (await page.getByTestId("total-base").textContent()) ?? "";

  // Picking Kencang recomputes live (no Pakai) and is labelled with the preview's engine confidence.
  await panel.getByRole("radio", { name: /^Kencang/ }).check();
  await expect(page.getByTestId("total-base")).not.toHaveText(totalBefore);
  await expect(eta).not.toHaveText(etaBefore);
  await expect(page.getByTestId("result-confidence")).toHaveText("perkiraan kasar");
  await expect(page.getByTestId("beginner-status")).toBeEmpty();

  // Lengkap still shows the shared (default) settings and the old result.
  await radio(page, "Lengkap").check();
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("24");
  await expect(page.getByTestId("total-base")).toHaveText(totalBefore);
  await expect(page.getByTestId("result-confidence")).toHaveCount(0);
  // Back in Pemula the panel starts from the applied choice again (nothing applied yet → default).
  await radio(page, "Pemula").check();
  await expect(panel.getByRole("radio", { name: /^Sedang/ })).toBeChecked();
  await settled(page);
  await expect(page.getByTestId("total-base")).toHaveText(totalBefore);

  // Pakai: now the shared settings change.
  await panel.getByRole("radio", { name: /^Kencang/ }).check();
  await expect(page.getByTestId("total-base")).not.toHaveText(totalBefore);
  await page.getByTestId("beginner-apply").click();
  await expect(page.getByTestId("beginner-status")).toContainText("Kencang");
  await radio(page, "Lengkap").check();
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("26.2");
  expect(errors).toEqual([]);
});

test("Pemula layout: two columns with a sticky result at 1280, one column without overflow at 375", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openRoute(page);
  const settings = page.locator(".settings-col");
  const hero = page.locator(".hasil-hero");
  const s = await settings.boundingBox();
  const h = await hero.boundingBox();
  expect(s && h).toBeTruthy();
  if (!s || !h) return;
  expect(h.x).toBeGreaterThan(s.x + s.width - 1); // result to the right of the inputs
  expect(Math.abs(h.y - s.y)).toBeLessThan(40); // same row
  expect(await hero.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
  // Route facts sit with the inputs.
  await expect(page.getByTestId("beginner-route-facts")).toContainText(/60(,0)? km · tanjakan \d/);

  // Scroll: the result stays in view.
  await page.mouse.wheel(0, 600);
  await expect.poll(async () => (await hero.boundingBox())?.y ?? -1).toBeLessThan(40);
  await expect.poll(async () => (await hero.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(0);

  await page.setViewportSize({ width: 375, height: 800 });
  const s2 = await settings.boundingBox();
  const h2 = await hero.boundingBox();
  if (!s2 || !h2) throw new Error("layout boxes missing");
  expect(Math.abs(h2.x - s2.x)).toBeLessThan(2); // stacked
  // (The route list / arrival tables are wider than 375 already on HEAD; out of scope while desktop comes first.)
  expect(await page.getByTestId("beginner-panel").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect((await page.getByTestId("beginner-panel").boundingBox())?.width ?? 999).toBeLessThanOrEqual(375);
  expect(await page.getByTestId("result").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test("Atur sendiri speed (question 3): climb estimate prefilled but not sent, bounds follow flat speed, flat 10 disables climb, errors never crash", async ({ page }) => {
  const errors = watchErrors(page);
  await openRoute(page);
  const panel = page.getByTestId("beginner-panel");
  await speedManualChip(page).check();
  const flat = panel.getByLabel("Speed datar saat masih segar (km/j)");
  const climb = panel.getByLabel("Speed di tanjakan (km/j)");
  const bounds = page.getByTestId("beginner-climb-bounds");
  const apply = page.getByTestId("beginner-apply");

  await expect(page.getByTestId("beginner-speed")).toContainText("Jangan pakai rata-rata satu ride dari Strava");
  // Prefilled from the last picked level (Sedang by default); empty would also mean Sedang (placeholder).
  await expect(flat).toHaveValue("24");
  await flat.fill("");
  await expect(flat).toHaveAttribute("placeholder", "24");
  await flat.fill("24");
  await expect(climb).toHaveValue(/^\d+(\.\d)?$/);
  await expect(climb).toHaveAttribute("data-dirty", "false");
  await expect(page.getByTestId("beginner-climb-hint")).toContainText("Speed di tanjakan sekitar 5%.");
  await expect(bounds).toHaveText(/^Masuk akal: \d+(,\d)?–\d+(,\d)? km\/j untuk setting kamu\.$/);
  const climbMin = (await climb.getAttribute("min")) ?? "";
  expect(Number(climbMin)).toBeGreaterThan(0);

  // Climb prefill is not sent: Apply stores no climbSpeedKmh; the flat prefill IS sent, with level "sedang".
  await apply.click();
  await expect(page.getByTestId("beginner-status")).not.toContainText("tanjakan");
  const first = await storedApplied(page);
  expect(first?.climbSpeedKmh).toBeUndefined();
  expect(first?.flatSpeedKmh).toBe(24);
  expect(first?.level).toBe("sedang");

  // Bounds and the (untouched) estimate follow the flat speed.
  const boundsBefore = (await bounds.textContent()) ?? "";
  const estimateBefore = await climb.inputValue();
  await flat.fill("30");
  await expect(bounds).not.toHaveText(boundsBefore);
  await expect(climb).not.toHaveValue(estimateBefore);
  await expect(climb).toHaveAttribute("data-dirty", "false");

  // Flat 10: no sensible climb speed → field disabled with the engine's reason.
  await flat.fill("10");
  await expect(climb).toBeDisabled();
  await expect(page.getByTestId("beginner-climb-hint")).not.toContainText("Masuk akal");
  await expect(page.getByTestId("beginner-climb-hint")).not.toBeEmpty();

  // Invalid flat: engine message, linked, preview marked stale, no crash.
  await flat.fill("60");
  const flatErr = page.getByTestId("beginner-flat-error");
  await expect(flatErr).toContainText("50");
  await expect(flat).toHaveAttribute("aria-invalid", "true");
  await expect(flat).toHaveAttribute("aria-describedby", new RegExp((await flatErr.getAttribute("id")) ?? "missing"));
  await expect(page.getByTestId("preview-stale")).toHaveText(/Perbaiki isian untuk memperbarui hasil/);
  await expect(page.locator(".hero.stale")).toHaveCount(1);
  await expect(apply).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("total-base")).toHaveText(/\d/); // last valid numbers stay

  // Valid flat again; an edited climb is sent; a climb outside the engine schema shows its message.
  await flat.fill("27");
  await expect(flatErr).toHaveCount(0);
  await expect(page.getByTestId("preview-stale")).toHaveCount(0);
  await expect(climb).toBeEnabled();
  // Out of the live bounds (even outside the 3–30 schema): one message naming the bounds, in id-ID format.
  const liveBounds = ((await bounds.textContent()) ?? "").match(/(\d+(?:,\d)?)–(\d+(?:,\d)?)/)?.[0] ?? "missing";
  await climb.fill("40");
  await expect(climb).toHaveAttribute("data-dirty", "true");
  const climbErr = page.getByTestId("beginner-climb-error");
  await expect(climbErr).toHaveText(`Di luar rentang masuk akal (${liveBounds} km/j).`);
  await expect(climb).toHaveAttribute("aria-describedby", new RegExp((await climbErr.getAttribute("id")) ?? "missing"));
  await climb.fill("3.5"); // inside the schema, below the live minimum: same message
  await expect(climbErr).toHaveText(`Di luar rentang masuk akal (${liveBounds} km/j).`);
  await climb.fill("40");
  await expect(apply).toHaveAttribute("aria-disabled", "true");
  // Click while invalid (two fields invalid): settings unchanged, ONE line naming the first field in DOM order, focus moves there.
  await flat.fill("60");
  const statusBefore = (await page.getByTestId("beginner-status").textContent()) ?? "";
  const storedBefore = await storedApplied(page);
  await apply.click({ force: true }); // real mouse click on the aria-disabled (still focusable) button
  const why = page.getByTestId("beginner-apply-reason");
  await expect(why).toHaveText("Perbaiki speed datar dulu.");
  await expect(why).toHaveCount(1);
  await expect(flat).toBeFocused();
  await expect(apply).toHaveAttribute("aria-describedby", (await why.getAttribute("id")) ?? "missing");
  await expect(page.getByTestId("beginner-status")).toHaveText(statusBefore);
  expect(await storedApplied(page)).toEqual(storedBefore);
  // Page order: question 3's speed comes before question 4's sleep, even when both are invalid.
  await page.getByTestId("beginner-sleep").getByRole("radio", { name: "Atur sendiri (opsional)", exact: true }).check();
  await panel.getByLabel("Tidur per malam (jam)").fill("11");
  await apply.click({ force: true });
  await expect(why).toHaveText("Perbaiki speed datar dulu.");
  await expect(flat).toBeFocused();
  await panel.getByLabel("Tidur per malam (jam)").fill("");
  await flat.fill("27");
  await expect(climbErr).toHaveText(new RegExp("^Di luar rentang masuk akal \\(\\d"));
  await apply.focus();
  await page.keyboard.press("Enter");
  await expect(why).toHaveText("Perbaiki speed tanjakan dulu.");
  await expect(climb).toBeFocused();
  await climb.fill("10");
  await expect(page.getByTestId("beginner-climb-error")).toHaveCount(0);
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");
  await apply.click();
  await expect(page.getByTestId("beginner-status")).toContainText("tanjakan 10 km/j");
  const stored = await storedApplied(page);
  expect(stored?.climbSpeedKmh).toBe(10);
  expect(stored?.flatSpeedKmh).toBe(27);

  // Persisted after reload; the edited climb stays edited; question 3 is back on Atur sendiri.
  await page.reload();
  await expect(speedManualChip(page)).toBeChecked();
  await expect(panel.getByLabel("Speed di tanjakan (km/j)")).toHaveValue("10");
  await expect(panel.getByLabel("Speed di tanjakan (km/j)")).toHaveAttribute("data-dirty", "true");
  await expect(panel.getByLabel("Speed datar saat masih segar (km/j)")).toHaveValue("27");
  expect(errors).toEqual([]);
});

test("Istirahat total: disabled without a route, converts to the stop rate with one; sleep-count hint from the preview", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  const panel = page.getByTestId("beginner-panel");
  await page.getByTestId("beginner-sleep").getByRole("radio", { name: "Atur sendiri (opsional)", exact: true }).check();
  const total = panel.getByLabel("Istirahat total (jam)");
  await expect(total).toBeDisabled();
  await expect(page.getByTestId("beginner-rest-total")).toContainText("Buka rute dulu");
  await expect(page.getByTestId("beginner-rest-route")).toHaveCount(0);
  // Its own item, not inside the sleep fieldset.
  await expect(page.getByTestId("beginner-sleep").getByLabel("Istirahat total (jam)")).toHaveCount(0);

  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  await expect(total).toBeEnabled();
  await expect(total).toHaveValue(/^\d+(\.\d)?$/); // hours from the preset's stop rate
  const routeHint = page.getByTestId("beginner-rest-route");
  await expect(routeHint).toHaveText("Dihitung ulang dari jarak rute ini.");
  await expect(total).toHaveAttribute("aria-describedby", new RegExp((await routeHint.getAttribute("id")) ?? "missing"));

  // 2 h over 60 km = 200 min / 100 km (engine helper), stored as the rate.
  await total.fill("2");
  await page.getByTestId("beginner-apply").click();
  await expect(page.getByTestId("beginner-status")).toContainText("stop");
  expect((await storedApplied(page))?.stopMinPer100Km).toBe(200);

  // Too many hours for this route: engine message, no crash.
  await total.fill("100");
  const restErr = page.getByTestId("beginner-rest-error");
  await expect(restErr).not.toBeEmpty();
  // Error and the route hint are both linked.
  await expect(total).toHaveAttribute("aria-describedby", new RegExp((await restErr.getAttribute("id")) ?? "missing"));
  await expect(total).toHaveAttribute("aria-describedby", new RegExp((await routeHint.getAttribute("id")) ?? "missing"));
  await expect(page.getByTestId("beginner-apply")).toHaveAttribute("aria-disabled", "true");
  await total.fill("2");
  await expect(page.getByTestId("beginner-rest-error")).toHaveCount(0);

  // Sleep-count hint: none while the preview has no sleep (60 km in daylight)…
  await settled(page);
  const count = page.getByTestId("beginner-sleep-count");
  await expect(count).toHaveCount(0);
  // …and "sekitar N kali" once the slow evening ride passes the engine's night window (≥ 6 h riding, from 23:00): slow, heavy, evening start.
  await page.locator('input[name="startLocal"]').fill("2026-12-01T18:00");
  await speedManualChip(page).check();
  await panel.getByLabel(/Berat badan/).fill("150");
  await panel.getByLabel("Speed datar saat masih segar (km/j)").fill("10");
  await panel.getByLabel("Tidur per malam (jam)").fill("2");
  await expect(count).toHaveText(/^sekitar \d+ kali tidur di rute ini\.$/);
  const n = Number(((await count.textContent()) ?? "").replace(/\D/g, ""));
  await settled(page);
  await expect(page.getByTestId("result")).toContainText(`${n}×`);
  expect(errors).toEqual([]);
});

test("question 3 Atur sendiri: reveals speed fields in q3, prefilled from the last level, sent result keeps that speed; q4 has no speed fields", async ({ page }) => {
  const errors = watchErrors(page);
  await openRoute(page);
  const panel = page.getByTestId("beginner-panel");
  const q3 = page.getByTestId("beginner-level");
  const flat = panel.getByLabel("Speed datar saat masih segar (km/j)");
  const climb = panel.getByLabel("Speed di tanjakan (km/j)");
  const lengkap = async (key: string) => {
    await radio(page, "Lengkap").check();
    const v = await page.locator(`input[name="${key}"]`).inputValue();
    await radio(page, "Pemula").check();
    return v;
  };

  // Istirahat total is visible without any chip; question 4 "Atur sendiri" adds only the sleep hours field.
  await expect(panel.getByLabel("Istirahat total (jam)")).toBeVisible();
  await expect(panel.getByLabel("Tidur per malam (jam)")).toHaveCount(0);
  await page.getByTestId("beginner-sleep").getByRole("radio", { name: "Atur sendiri (opsional)", exact: true }).check();
  await expect(panel.getByLabel("Tidur per malam (jam)")).toBeVisible();
  await expect(page.getByTestId("beginner-manual")).not.toContainText("Istirahat total");
  await expect(flat).toHaveCount(0);
  await expect(climb).toHaveCount(0);
  await expect(page.getByTestId("beginner-speed")).toHaveCount(0);
  await expect(panel.getByText("Atur sendiri: speed (opsional)")).toHaveCount(0); // old separate section is gone
  await page.getByTestId("beginner-sleep").getByRole("radio", { name: "Sampai pagi", exact: true }).check();

  // Apply Kencang and note what the engine set.
  await panel.getByRole("radio", { name: /^Kencang/ }).check();
  await page.getByTestId("beginner-apply").click();
  await expect(page.getByTestId("beginner-status")).toContainText("Kencang");
  const kencangFlat = await lengkap("flatSpeedKmh");
  const kencangClimbPct = await lengkap("climbPowerPct");
  const kencangStop = await lengkap("stopMinPer100Km");

  // Keyboard: arrow from Kencang lands on the q3 "Atur sendiri" chip (same radio group); fields appear inside q3.
  await panel.getByRole("radio", { name: /^Kencang/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(speedManualChip(page)).toBeChecked();
  await expect(speedManualChip(page)).toBeFocused();
  await expect(q3.getByTestId("beginner-speed")).toBeVisible();
  await expect(q3.getByLabel("Speed datar saat masih segar (km/j)")).toBeVisible();
  await expect(q3.getByLabel("Speed di tanjakan (km/j)")).toBeVisible();
  await expect(page.getByTestId("beginner-speed-level-hint")).toHaveText("Lama stop ikut skala Sedang, kecuali Istirahat total diisi.");
  await expect(page.getByTestId("beginner-climb-bounds")).toHaveText(/^Masuk akal: \d+(,\d)?–\d+(,\d)? km\/j untuk setting kamu\.$/);
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");

  // Prefill = Kencang's own flat speed; the climb shows the estimate (not edited, not sent).
  await expect(flat).toHaveValue(kencangFlat);
  await expect(climb).toHaveAttribute("data-dirty", "false");

  // Pakai: level "sedang" + the prefilled flat speed is sent; the speeds match Kencang, only the stop scale is Sedang's.
  await page.getByTestId("beginner-apply").click();
  await expect(page.getByTestId("beginner-status")).toContainText("speed atur sendiri");
  const stored = await storedApplied(page);
  expect(stored?.level).toBe("sedang");
  expect(stored?.flatSpeedKmh).toBe(Number(kencangFlat));
  expect(stored?.climbSpeedKmh).toBeUndefined();
  expect(await lengkap("flatSpeedKmh")).toBe(kencangFlat);
  expect(await lengkap("climbPowerPct")).toBe(kencangClimbPct);
  const sedangStop = await lengkap("stopMinPer100Km");
  expect(Number(sedangStop)).toBeGreaterThan(Number(kencangStop)); // Sedang stop scale (Kencang divides stops by its factor)

  // An applied flat speed counts as the rider's own (nothing extra is stored to tell a sent prefill from a typed
  // value): after the panel remounts, Santai → Atur sendiri keeps it instead of re-prefilling.
  await panel.getByRole("radio", { name: /^Santai/ }).check();
  await expect(page.getByTestId("beginner-speed")).toHaveCount(0);
  await speedManualChip(page).check();
  await expect(flat).toHaveValue(kencangFlat);
  expect(errors).toEqual([]);
});

test("old saved prefs (level + speeds, before speed moved to question 3) load as question 3 Atur sendiri", async ({ page }) => {
  // FE-3 era: Kencang with only an edited climb speed; question 4 had the speeds under its Atur sendiri.
  await page.addInitScript(() => {
    localStorage.setItem("urs:ui:v1", JSON.stringify({ mode: "pemula", applied: { level: "kencang", restStyle: "tidur-malam", climbSpeedKmh: 10 } }));
  });
  await page.goto("/");
  const panel = page.getByTestId("beginner-panel");
  await expect(speedManualChip(page)).toBeChecked();
  // No stored flat speed: the stored level's flat speed is filled in (and sent), so the speed does not drop to Sedang.
  await expect(panel.getByLabel("Speed datar saat masih segar (km/j)")).toHaveValue("26.2");
  await expect(panel.getByLabel("Speed di tanjakan (km/j)")).toHaveValue("10");
  await expect(panel.getByLabel("Speed di tanjakan (km/j)")).toHaveAttribute("data-dirty", "true");
  // Question 4 is not forced to Atur sendiri by a speed.
  await expect(page.getByTestId("beginner-sleep").getByRole("radio", { name: "Sampai pagi", exact: true })).toBeChecked();
  await expect(page.getByTestId("beginner-manual")).toHaveCount(0);
});

test("old saved prefs with flat speed + stop rate: q3 and q4 both on Atur sendiri", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "urs:ui:v1",
      JSON.stringify({ mode: "pemula", applied: { level: "santai", restStyle: "tidur-malam", flatSpeedKmh: 27, stopMinPer100Km: 90, sleepHours: 2 } }),
    );
  });
  await page.goto("/");
  const panel = page.getByTestId("beginner-panel");
  await expect(speedManualChip(page)).toBeChecked();
  await expect(panel.getByLabel("Speed datar saat masih segar (km/j)")).toHaveValue("27");
  await expect(panel.getByLabel("Speed di tanjakan (km/j)")).toHaveAttribute("data-dirty", "false");
  await expect(page.getByTestId("beginner-sleep").getByRole("radio", { name: "Atur sendiri (opsional)", exact: true })).toBeChecked();
  await expect(panel.getByLabel("Tidur per malam (jam)")).toHaveValue("2");
  // Picking a level again leaves Atur sendiri and hides the speed fields.
  await panel.getByRole("radio", { name: /^Santai/ }).check();
  await expect(page.getByTestId("beginner-speed")).toHaveCount(0);
});

test("question 3 Atur sendiri is a normal radio row with a description, reachable with arrow keys", async ({ page }) => {
  await openRoute(page);
  const q3 = page.getByTestId("beginner-level");
  await expect(q3.locator("label.choice")).toHaveCount(4); // Santai, Sedang, Kencang, Atur sendiri
  await expect(q3.locator(".chip-radio")).toHaveCount(0); // pills only for the sleep-hour chips
  const row = q3.locator("label.choice").nth(3);
  await expect(row).toContainText("Atur sendiri");
  await expect(row.locator(".choice-hint")).toHaveText("isi speed datar dan tanjakan sendiri");
  await expect(row).not.toContainText("opsional");
  await expect(speedManualChip(page)).toHaveAccessibleName(/^Atur sendiri isi speed datar dan tanjakan sendiri$/);
  // Same radio group: arrow keys cycle through all four.
  await q3.getByRole("radio", { name: /^Kencang/ }).check();
  await q3.getByRole("radio", { name: /^Kencang/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(speedManualChip(page)).toBeChecked();
  await expect(page.getByTestId("beginner-speed")).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(q3.getByRole("radio", { name: /^Kencang/ })).toBeChecked();
  await expect(page.getByTestId("beginner-speed")).toHaveCount(0);
});

test("typed speeds are remembered across level switches; a never-edited field still prefills from the last level", async ({ page }) => {
  const errors = watchErrors(page);
  await openRoute(page);
  const panel = page.getByTestId("beginner-panel");
  const flat = panel.getByLabel("Speed datar saat masih segar (km/j)");
  const climb = panel.getByLabel("Speed di tanjakan (km/j)");

  // Never edited: prefill follows the last picked level (Kencang, then Santai).
  await panel.getByRole("radio", { name: /^Kencang/ }).check();
  await speedManualChip(page).check();
  const kencangFlat = await flat.inputValue();
  await panel.getByRole("radio", { name: /^Santai/ }).check();
  await speedManualChip(page).check();
  const santaiFlat = await flat.inputValue();
  expect(Number(santaiFlat)).toBeLessThan(Number(kencangFlat));
  await expect(climb).toHaveAttribute("data-dirty", "false");

  // Typed values come back after picking a level and returning.
  await flat.fill("28");
  await climb.fill("9");
  await panel.getByRole("radio", { name: /^Kencang/ }).check();
  await expect(page.getByTestId("beginner-speed")).toHaveCount(0);
  await speedManualChip(page).check();
  await expect(flat).toHaveValue("28");
  await expect(climb).toHaveValue("9");
  await expect(climb).toHaveAttribute("data-dirty", "true");

  // Per field: only flat typed → climb (never edited) shows the estimate for the sent flat speed again.
  await page.reload(); // fresh session, nothing applied yet
  await panel.getByRole("radio", { name: /^Kencang/ }).check();
  await speedManualChip(page).check();
  await flat.fill("27");
  await panel.getByRole("radio", { name: /^Sedang/ }).check();
  await speedManualChip(page).check();
  await expect(flat).toHaveValue("27");
  await expect(climb).toHaveAttribute("data-dirty", "false");
  await expect(climb).toHaveValue(/^\d+(\.\d)?$/);

  // Whatever flat shows is what gets sent.
  await page.getByTestId("beginner-apply").click();
  const stored = await storedApplied(page);
  expect(stored?.flatSpeedKmh).toBe(27);
  expect(stored?.level).toBe("sedang");
  expect(stored?.climbSpeedKmh).toBeUndefined();
  expect(errors).toEqual([]);
});

test("Istirahat total: visible without the sleep chip, restored from prefs without forcing Atur sendiri; makes confidence perkiraan kasar", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("urs:ui:v1", JSON.stringify({ mode: "pemula", applied: { level: "sedang", restStyle: "tidur-malam", stopMinPer100Km: 200 } }));
  });
  await openRoute(page);
  const panel = page.getByTestId("beginner-panel");
  const total = panel.getByLabel("Istirahat total (jam)");
  await expect(page.getByTestId("beginner-sleep").getByRole("radio", { name: "Sampai pagi", exact: true })).toBeChecked();
  await expect(page.getByTestId("beginner-manual")).toHaveCount(0);
  await expect(total).toHaveValue("2"); // 200 min/100 km on 60 km
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");
  // Cleared = preset: back to the calibrated Sedang + Tidur malam.
  await total.fill("");
  await expect(page.getByTestId("beginner-confidence")).toHaveText("dikalibrasi");
  await total.fill("1");
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");
  await expect(total).toHaveAttribute("aria-describedby", new RegExp((await page.getByTestId("beginner-rest-route").getAttribute("id")) ?? "missing"));
  // Focus-first-invalid follows page order: tidur (q4 chip) before Istirahat total before berat badan.
  await page.getByTestId("beginner-sleep").getByRole("radio", { name: "Atur sendiri (opsional)", exact: true }).check();
  await panel.getByLabel("Tidur per malam (jam)").fill("11");
  await total.fill("100");
  await panel.getByLabel(/Berat badan/).fill("10");
  await page.getByTestId("beginner-apply").click({ force: true });
  await expect(page.getByTestId("beginner-apply-reason")).toHaveText("Perbaiki tidur per malam dulu.");
  await expect(panel.getByLabel("Tidur per malam (jam)")).toBeFocused();
  await panel.getByLabel("Tidur per malam (jam)").fill("2");
  await page.getByTestId("beginner-apply").click({ force: true });
  await expect(page.getByTestId("beginner-apply-reason")).toHaveText("Perbaiki istirahat total dulu.");
  await expect(total).toBeFocused();
});

test("old prefs without any FE-3d field load intact; nothing new is persisted", async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("urs:ui:v1", JSON.stringify({ mode: "pemula", applied: { level: "kencang", restStyle: "gas-terus", sleepHours: 3, massKg: 70 } }));
      sessionStorage.setItem("seeded", "1");
    }
  });
  await openRoute(page);
  const panel = page.getByTestId("beginner-panel");
  await expect(panel.getByRole("radio", { name: /^Kencang/ })).toBeChecked();
  await expect(panel.getByRole("radio", { name: /^Gas terus/ })).toBeChecked();
  await expect(page.getByTestId("beginner-sleep").getByRole("radio", { name: "3 jam", exact: true })).toBeChecked();
  await expect(panel.getByLabel(/Berat badan/)).toHaveValue("70");
  await expect(page.getByTestId("beginner-speed")).toHaveCount(0);
  await expect(page.getByTestId("beginner-manual")).toHaveCount(0);
  // Apply: the stored object only has BeginnerInput keys (no speed-manual flag or other new field).
  await speedManualChip(page).check();
  await page.getByTestId("beginner-apply").click();
  await expect(page.getByTestId("beginner-status")).toContainText("speed atur sendiri");
  const keys = Object.keys((await storedApplied(page)) ?? {});
  for (const k of keys) expect(["level", "restStyle", "massKg", "sleepHours", "stopMinPer100Km", "flatSpeedKmh", "climbSpeedKmh"]).toContain(k);
  expect((await storedApplied(page))?.level).toBe("sedang");
  await page.reload();
  await expect(speedManualChip(page)).toBeChecked();
  await expect(page.getByTestId("beginner-sleep").getByRole("radio", { name: "3 jam", exact: true })).toBeChecked();
});
