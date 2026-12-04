import { defineConfig } from "@playwright/test";

/**
 * Browser tests: real Chrome against a real server, Postgres, Redis and S3
 * (start them with `docker compose up -d db redis s3 s3-init` in server/).
 *
 * Runs its own API server on port 4100 and Vite on 5174, so it doesn't clash
 * with a dev setup on 4000 / 5173.
 */
const API_PORT = 4100;
const WEB_PORT = 5174;

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    // The installed Google Chrome, so no browser download is needed.
    channel: "chrome",
    viewport: { width: 1280, height: 760 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "bun src/index.ts",
      cwd: "../server",
      env: { PORT: String(API_PORT) },
      // Answers 401 without a token, which Playwright counts as "up".
      url: `http://localhost:${API_PORT}/api/auth/me`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: `bunx vite --port ${WEB_PORT} --strictPort --bypass-lock`,
      cwd: "../client",
      env: { ZUNO_API: `http://localhost:${API_PORT}` },
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
