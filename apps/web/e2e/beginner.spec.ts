import { expect, test, type Dialog } from "@playwright/test";
import { fileURLToPath } from "node:url";

const GPX = fileURLToPath(new URL("../../../packages/engine/src/__tests__/fixtures/route-checkpoints.gpx", import.meta.url));

test("beginner mode: 4 questions, engine confidence label, preset keeps the route plan, confirm before overwrite", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  const dialogs: string[] = [];
  let acceptDialog = false;
  page.on("dialog", (d: Dialog) => {
    dialogs.push(d.message());
    void (acceptDialog ? d.accept() : d.dismiss());
  });
  const panel = page.getByTestId("beginner-panel");
  const rows = page.getByTestId("cp-row");
  const radio = (name: string) => page.getByRole("radio", { name, exact: true });
  const levelRadio = (title: string) => panel.getByRole("radio", { name: new RegExp(`^${title}`) });

  // First run: Pemula is the default and the full form is not rendered.
  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  await expect(radio("Pemula")).toBeChecked();
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("beginner-route")).toContainText("route-checkpoints");
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveCount(0);

  // Confidence comes from the engine: sedang + tidur malam is the calibrated one.
  await expect(levelRadio("Sedang")).toBeChecked();
  await expect(page.getByTestId("beginner-confidence")).toHaveText("dikalibrasi");
  await expect(page.getByTestId("beginner-rough-hint")).toHaveCount(0);
  await levelRadio("Kencang").check();
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");
  // "perkiraan kasar" gets a visible plain-language hint, linked to the badge.
  const roughHint = page.getByTestId("beginner-rough-hint");
  await expect(roughHint).toContainText("belum dicocokkan dengan ride nyata");
  await expect(roughHint).toContainText("Sedang + Tidur malam"); // the calibrated combo, as reported by the engine
  await expect(page.getByTestId("beginner-confidence")).toHaveAttribute("aria-describedby", (await roughHint.getAttribute("id")) ?? "missing");

  // Out-of-range weight (engine throws ZodError) → inline error, apply disabled.
  const mass = panel.getByLabel(/Berat badan/);
  await mass.fill("10");
  await expect(page.getByTestId("beginner-mass-error")).toBeVisible();
  await expect(mass).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("beginner-apply")).toBeDisabled();
  // Disabled apply says why, and the reason is linked to the button.
  const why = page.getByTestId("beginner-apply-reason");
  await expect(why).toHaveText("Perbaiki berat badan dulu.");
  await expect(page.getByTestId("beginner-apply")).toHaveAttribute("aria-describedby", (await why.getAttribute("id")) ?? "missing");
  await mass.fill("");
  await expect(why).toHaveCount(0);
  await expect(page.getByTestId("beginner-apply")).not.toHaveAttribute("aria-describedby", /./);
  await expect(page.getByTestId("beginner-mass-error")).toHaveCount(0);

  await page.locator('input[name="startLocal"]').fill("2026-12-01T05:00");
  const before = await page.getByTestId("total-base").textContent();

  // Settings are still the defaults → no confirm.
  await page.getByTestId("beginner-apply").click();
  expect(dialogs).toHaveLength(0);
  await expect(page.getByTestId("beginner-status")).toContainText("Kencang");
  await expect(page.getByTestId("result-confidence")).toHaveText("perkiraan kasar");
  const resultHint = page.getByTestId("result-rough-hint");
  await expect(resultHint).toContainText("mode Lengkap");
  await expect(page.getByTestId("result-confidence")).toHaveAttribute("aria-describedby", (await resultHint.getAttribute("id")) ?? "missing");
  await expect(page.getByTestId("total-base")).not.toHaveText(before ?? "");

  // Full form shows what the preset set, and the start typed in Pemula.
  await radio("Lengkap").check();
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("26.2");
  await expect(page.locator('input[name="startLocal"]')).toHaveValue("2026-12-01T05:00");

  // Hand edits: the result no longer claims to come from the preset.
  await page.getByRole("button", { name: /Ambil dari waypoint GPX\/FIT \(3\)/ }).click();
  await expect(rows).toHaveCount(3);
  await page.locator('input[name="flatSpeedKmh"]').fill("20");
  await expect(page.getByTestId("result-confidence")).toHaveCount(0);
  await expect(page.getByTestId("result-rough-hint")).toHaveCount(0);

  // Re-applying over hand edits asks first; dismiss keeps them.
  await radio("Pemula").check();
  await page.getByTestId("beginner-apply").click();
  expect(dialogs).toHaveLength(1);
  await expect(page.getByTestId("result-confidence")).toHaveCount(0);

  acceptDialog = true;
  await page.getByTestId("beginner-apply").click();
  expect(dialogs).toHaveLength(2);
  await expect(page.getByTestId("result-confidence")).toHaveText("perkiraan kasar");

  // The preset never touches the route plan.
  await radio("Lengkap").check();
  await expect(page.locator('input[name="flatSpeedKmh"]')).toHaveValue("26.2");
  await expect(rows).toHaveCount(3);
  await expect(page.locator('input[name="startLocal"]')).toHaveValue("2026-12-01T05:00");

  // Mode and the applied choice persist.
  await radio("Pemula").check();
  await page.reload();
  await expect(radio("Pemula")).toBeChecked();
  await expect(levelRadio("Kencang")).toBeChecked();
  await expect(page.getByTestId("result-confidence")).toHaveText("perkiraan kasar");

  expect(consoleErrors).toEqual([]);
});

test("stored beginner prefs: out-of-range weight is dropped on load, mode and level are kept", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("urs:ui:v1", JSON.stringify({ mode: "pemula", applied: { level: "kencang", restStyle: "gas-terus", massKg: 999 } }));
  });
  await page.goto("/");
  const panel = page.getByTestId("beginner-panel");
  await expect(page.getByRole("radio", { name: "Pemula", exact: true })).toBeChecked();
  await expect(panel.getByRole("radio", { name: /^Kencang/ })).toBeChecked();
  await expect(panel.getByRole("radio", { name: /^Gas terus/ })).toBeChecked();
  await expect(panel.getByLabel(/Berat badan/)).toHaveValue("");
  await expect(page.getByTestId("beginner-mass-error")).toHaveCount(0);
});
