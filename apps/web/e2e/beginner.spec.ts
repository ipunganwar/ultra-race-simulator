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

test("beginner sleep sub-choice: chips per rest style, gas-terus default, short-sleep hint, Atur sendiri validation", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  await page.goto("/");
  await page.getByTestId("gpx-input").setInputFiles(GPX);
  await expect(page.getByTestId("result")).toContainText("60.0 km");
  const panel = page.getByTestId("beginner-panel");
  const sleep = page.getByTestId("beginner-sleep");
  const chip = (name: string) => sleep.getByRole("radio", { name, exact: true });
  const rest = (title: string) => panel.getByRole("radio", { name: new RegExp(`^${title}`) });
  const apply = page.getByTestId("beginner-apply");

  // Still 4 numbered questions; the sleep choice is a sub-fieldset under question 4.
  await expect(panel.locator(".q-title")).toHaveCount(5); // 4 questions + the optional weight field
  await expect(panel.getByRole("group", { name: "4. Gaya istirahat" }).getByTestId("beginner-sleep")).toBeVisible();

  // Tidur malam: "Sampai pagi" default (= no sleepHours) and stays calibrated for Sedang.
  await expect(sleep.locator("legend")).toHaveText("Tidur berapa jam tiap malam?");
  await expect(chip("Sampai pagi")).toBeChecked();
  for (const label of ["1,5 jam", "3 jam", "4,5 jam", "6 jam", "Atur sendiri"]) await expect(chip(label)).toBeVisible();
  await expect(page.getByTestId("beginner-confidence")).toHaveText("dikalibrasi");
  await expect(page.getByTestId("beginner-short-sleep")).toHaveCount(0);

  // Gas terus: different legend, no "Sampai pagi", defaults to 3 jam (≤ 3 → short-sleep hint, linked).
  await rest("Gas terus").check();
  await expect(sleep.locator("legend")).toHaveText("Sekali tidur berapa jam?");
  await expect(chip("Sampai pagi")).toHaveCount(0);
  await expect(chip("3 jam")).toBeChecked();
  const hint = page.getByTestId("beginner-short-sleep");
  await expect(hint).toHaveText("Tidur pendek bikin perkiraan cenderung terlalu cepat, siapin cadangan waktu.");
  await expect(sleep).toHaveAttribute("aria-describedby", (await hint.getAttribute("id")) ?? "missing");
  await chip("4,5 jam").check();
  await expect(hint).toHaveCount(0);

  // Berhenti sering keeps the chosen hours; legend switches back.
  await rest("Berhenti sering").check();
  await expect(sleep.locator("legend")).toHaveText("Tidur berapa jam tiap malam?");
  await expect(chip("4,5 jam")).toBeChecked();

  // Sedang + Tidur malam + 1,5 jam: manual sleep → engine says "perkiraan kasar"; hint shows.
  await rest("Tidur malam").check();
  await chip("1,5 jam").check();
  await expect(page.getByTestId("beginner-short-sleep")).toBeVisible();
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");
  await chip("Sampai pagi").check();
  await expect(page.getByTestId("beginner-confidence")).toHaveText("dikalibrasi");

  // Atur sendiri from "Sampai pagi" (tidur malam): stop prefilled from the engine; sleep left empty because
  // "until morning" has no fixed length. No message on open; pressing Apply reveals it and focuses the field.
  await chip("Atur sendiri").check();
  const stop = panel.getByLabel("Stop pendek (menit per 100 km)");
  const hours = panel.getByLabel("Tidur (jam)");
  await expect(stop).toHaveValue(/^\d+(\.\d+)?$/);
  await expect(hours).toHaveValue("");
  await expect(page.getByTestId("beginner-sleep-error")).toHaveCount(0);
  await expect(hours).not.toHaveAttribute("aria-invalid", "true");
  await expect(apply).toBeEnabled();
  const statusBefore = (await page.getByTestId("beginner-status").textContent()) ?? "";
  await apply.click();
  await expect(page.getByTestId("beginner-sleep-error")).toHaveText("Isi lama tidur dulu.");
  await expect(hours).toBeFocused();
  await expect(hours).toHaveAttribute("aria-invalid", "true");
  await expect(apply).toBeDisabled();
  await expect(page.getByTestId("beginner-status")).toHaveText(statusBefore); // nothing was applied

  // From a chip, Atur sendiri keeps that chip's hours (no message).
  await chip("3 jam").check();
  await hours.waitFor({ state: "detached" });
  await chip("Atur sendiri").check();
  await expect(hours).toHaveValue("3");
  await expect(page.getByTestId("beginner-sleep-error")).toHaveCount(0);
  await expect(stop).toHaveAttribute("min", "0");
  await expect(stop).toHaveAttribute("max", "600");
  await expect(hours).toHaveAttribute("min", "0.5");
  await expect(hours).toHaveAttribute("max", "10");
  await expect(hours).toHaveAttribute("step", "0.5");
  await expect(stop).toHaveValue(/^\d+(\.\d+)?$/);
  await expect(hours).toHaveValue(/^\d+(\.\d+)?$/);
  await expect(page.getByTestId("beginner-confidence")).toHaveText("perkiraan kasar");
  await expect(apply).toBeEnabled();

  // Empty stop must not become 0 ("never stops"): Apply blocked with a visible, linked reason.
  await stop.fill("");
  const stopErr = page.getByTestId("beginner-stop-error");
  await expect(stopErr).toHaveText("Isi stop pendek dulu.");
  await expect(stop).toHaveAttribute("aria-invalid", "true");
  await expect(stop).toHaveAttribute("aria-describedby", (await stopErr.getAttribute("id")) ?? "missing");
  await expect(apply).toBeDisabled();
  const why = page.getByTestId("beginner-apply-reason");
  await expect(why).toHaveText("Perbaiki isian Atur sendiri dulu.");
  await expect(apply).toHaveAttribute("aria-describedby", (await why.getAttribute("id")) ?? "missing");
  await expect(page.getByTestId("beginner-preview")).toHaveCount(0);

  // Out of range and off-step are rejected too (engine schemas, safeParse; no crash).
  await stop.fill("601");
  await expect(stopErr).toContainText("antara 0 dan 600");
  await stop.fill("90");
  await expect(stopErr).toHaveCount(0);
  await hours.fill("");
  await expect(page.getByTestId("beginner-sleep-error")).toHaveText("Isi lama tidur dulu.");
  await expect(apply).toBeDisabled();
  await hours.fill("2.25");
  await expect(page.getByTestId("beginner-sleep-error")).toContainText("kelipatan 0,5 jam");
  await hours.fill("11");
  await expect(page.getByTestId("beginner-sleep-error")).toContainText("0,5 jam dan 10 jam");
  await expect(apply).toBeDisabled();

  // Valid manual values: hint for ≤ 3 h is linked to the hours field, apply works, badge is "perkiraan kasar".
  await hours.fill("2");
  await expect(page.getByTestId("beginner-sleep-error")).toHaveCount(0);
  const shortHint = page.getByTestId("beginner-short-sleep");
  await expect(hours).toHaveAttribute("aria-describedby", (await shortHint.getAttribute("id")) ?? "missing");
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(page.getByTestId("beginner-status")).toContainText("tidur 2 jam, stop 90 mnt/100 km");
  await expect(page.getByTestId("result-confidence")).toHaveText("perkiraan kasar");

  // Persisted: the manual values come back after reload.
  await page.reload();
  await expect(chip("Atur sendiri")).toBeChecked();
  await expect(panel.getByLabel("Stop pendek (menit per 100 km)")).toHaveValue("90");
  await expect(panel.getByLabel("Tidur (jam)")).toHaveValue("2");
  await expect(page.getByTestId("result-confidence")).toHaveText("perkiraan kasar");

  expect(consoleErrors).toEqual([]);
});

test("stored beginner prefs: invalid sleepHours / stop rate are dropped, mode and level kept", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "urs:ui:v1",
      JSON.stringify({ mode: "pemula", applied: { level: "kencang", restStyle: "tidur-malam", sleepHours: 2.25, stopMinPer100Km: -5 } }),
    );
  });
  await page.goto("/");
  const panel = page.getByTestId("beginner-panel");
  await expect(page.getByRole("radio", { name: "Pemula", exact: true })).toBeChecked();
  await expect(panel.getByRole("radio", { name: /^Kencang/ })).toBeChecked();
  await expect(page.getByTestId("beginner-sleep").getByRole("radio", { name: "Sampai pagi", exact: true })).toBeChecked();
  await expect(page.getByTestId("beginner-manual")).toHaveCount(0);
});
