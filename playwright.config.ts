import { defineConfig, devices } from "@playwright/test";

// Browser tests of the production build (`npm run e2e`): three engines at eight widths, plus three device presets.
// They are not part of `npm run check`: they need the browsers (`npx playwright install`) and, on their first run, fetch the map tiles from OpenFreeMap (kept in e2e/.tiles and reused after that).
const PORT = Number(process.env.E2E_PORT ?? 4173);

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/setup.ts",
  testMatch: "*.e2e.ts",
  outputDir: "e2e/.results",
  fullyParallel: true,
  workers: process.env.CI ? 2 : 6,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 }, // a phone preset at 2.6x with a WebGL map is slow when six workers share the machine
  reporter: [["list"], ["json", { outputFile: "e2e/.results/report.json" }]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "off", screenshot: "only-on-failure" },
  webServer: { command: "tsx e2e/server.ts", url: `http://127.0.0.1:${PORT}/robots.txt`, reuseExistingServer: !process.env.CI },
  projects: [
    { name: "chromium", grep: /@desktop/, use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", grep: /@desktop/, use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", grep: /@desktop/, use: { ...devices["Desktop Safari"] } },
    { name: "iphone-15", grep: /@device/, use: { ...devices["iPhone 15"] } },
    { name: "pixel-8", grep: /@device/, use: { ...devices["Pixel 8"] } },
    { name: "ipad", grep: /@device/, use: { ...devices["iPad (gen 7)"] } },
  ],
});
