import { defineConfig, devices } from "@playwright/test";

/**
 * Screenshot tests of the whole app (tests/screenshots/): on desktop, which the app is for (DR-23), and on a phone, where
 * the basics should still look normal: nothing wider than the screen, and no text squeezed into a sliver.
 * Sign-in, Google Health and the meal prep API are faked, so the tests need no account and no network.
 *
 * `npm run test:screenshots` checks them; `npm run test:screenshots -- --update-snapshots` takes new reference images.
 */
export default defineConfig({
  testDir: "tests/screenshots",
  // Reference images are kept per platform (`-linux`); fonts differ between systems, so they are compared loosely.
  snapshotPathTemplate: "{testDir}/__screenshots__/{testFilePath}/{arg}-{projectName}-{platform}{ext}",
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.02, animations: "disabled" } },
  fullyParallel: true,
  forbidOnly: Boolean(process.env["CI"]),
  reporter: process.env["CI"] ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://localhost:5173",
    locale: "en-AU",
    timezoneId: "Australia/Sydney",
    colorScheme: "light",
    trace: "off",
  },
  projects: [
    // The narrowest common phone (360px) and a large one (412px), both in Chromium, the only browser the tests need.
    { name: "phone-narrow", use: { ...devices["Galaxy S24"] }, testMatch: "phone.spec.ts" },
    { name: "phone-wide", use: { ...devices["Pixel 7"] }, testMatch: "phone.spec.ts" },
    // Desktop, the app's target (DR-23): a laptop's 1280px, where the header is tightest, and a wide 1600px screen.
    { name: "laptop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } }, testMatch: "desktop.spec.ts" },
    { name: "desktop-wide", use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 900 } }, testMatch: "desktop.spec.ts" },
  ],
  webServer: {
    command: "npx vite --port 5173 --strictPort",
    url: "http://localhost:5173",
    reuseExistingServer: !process.env["CI"],
    // A client ID so that the app goes past its setup screen; the tests never reach Google.
    // The Claude chat's address is faked too (fake-backend.ts), so the header has its Chat button, as in production.
    env: { VITE_GOOGLE_CLIENT_ID: "screenshot-tests.apps.googleusercontent.com", VITE_FOOD_INDEX_URL: "", VITE_CHAT_URL: "https://chat.test/" },
  },
});
