import type { Page } from "@playwright/test";

/**
 * A fresh browser starts in the Pemula (beginner) mode. Specs that exercise the full form start in
 * "Lengkap" instead; set only when absent so a reload inside the test keeps whatever the app saved.
 */
export async function startInFullMode(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (localStorage.getItem("urs:ui:v1") === null) localStorage.setItem("urs:ui:v1", JSON.stringify({ mode: "lengkap", applied: null }));
  });
}
