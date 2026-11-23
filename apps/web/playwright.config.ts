import { defineConfig, devices } from "@playwright/test";

// Browsers live inside the project (PLAYWRIGHT_BROWSERS_PATH=0, set by the npm scripts).
const PORT = 5199;
// E2E_PROD=1 runs against the production build (vite build + preview) instead of the dev server.
const prod = process.env["E2E_PROD"] === "1";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  reporter: "list",
  // Fixed time zone so clock times and night/day are deterministic.
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", timezoneId: "Asia/Jakarta", locale: "id-ID" },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // On macOS the headless shell's separate GPU process crashed repeatedly ("icudtl.dat not found
        // in bundle" → "GPU process isn't usable"). Running GPU in-process avoids that; WebGL still works.
        launchOptions: { args: ["--in-process-gpu"] },
      },
    },
  ],
  webServer: {
    command: prod
      ? `pnpm exec vite build && pnpm exec vite preview --port ${PORT} --strictPort`
      : `pnpm exec vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
