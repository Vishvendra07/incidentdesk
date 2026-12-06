import { chromium } from "playwright";
import { copyFile, mkdir, mkdtemp, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baseURL = process.env.INCIDENTDESK_BASE_URL ?? "http://localhost:3000";
const screenshotPath = path.resolve(
  process.env.INCIDENTDESK_SCREENSHOT ?? path.join(root, "assets", "incidentdesk-demo.png"),
);
const videoPath = path.resolve(
  process.env.INCIDENTDESK_VIDEO ?? path.join(root, "artifacts", "incidentdesk-demo.webm"),
);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await Promise.all([
  mkdir(path.dirname(screenshotPath), { recursive: true }),
  mkdir(path.dirname(videoPath), { recursive: true }),
]);
const tempVideoDir = await mkdtemp(
  path.join(path.dirname(videoPath), ".incidentdesk-video-tmp-"),
);

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  recordVideo: { dir: tempVideoDir, size: { width: 1440, height: 1000 } },
});
const page = await context.newPage();
const video = page.video();

try {
  // The long-lived local acceptance database may contain a synthetic INC-9001
  // log-test fixture absent from the source seed. Keep the recorded demo on the
  // reproducible source-seeded incident list without changing the database.
  await page.route(
    (url) => url.origin === "http://localhost:4000" && url.pathname === "/incidents",
    async (route) => {
      const response = await route.fetch();
      const incidents = await response.json();
      await route.fulfill({
        response,
        json: incidents.filter((incident) => incident.id !== "INC-9001"),
      });
    },
  );
  await page.goto(baseURL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.getByRole("button", { name: /Avery Kim/ }).waitFor();
  await page.getByRole("button", { name: /Avery Kim/ }).click();
  await page.getByRole("heading", { name: "Checkout latency elevated" }).waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector(".inc-id")?.textContent?.trim() === "INC-4827" &&
      (document
        .querySelector(".ProseMirror")
        ?.textContent?.includes("Checkout p95 latency increased") ?? false),
    undefined,
    { timeout: 20000 },
  );
  await page.getByText("● Live").waitFor({ timeout: 15000 });
  await wait(1500);
  await page.screenshot({ path: screenshotPath, animations: "disabled" });

  await page.getByRole("tab", { name: "Tasks" }).click();
  await page.getByText("Check DB load and slow query log").first().waitFor();
  await wait(1400);

  await page.getByRole("tab", { name: "Logs" }).click();
  await page.getByRole("table", { name: "Incident logs" }).waitFor();
  await page.locator(".log-scroll").evaluate((element) => {
    element.scrollTop = 38 * 50000;
  });
  await page.locator('[aria-rowindex="50002"]').waitFor();
  await wait(1600);

  await page.getByRole("tab", { name: "Investigation" }).click();
  await wait(1800);
} finally {
  await page.close();
  await context.close();
  await browser.close();
}

if (!video) throw new Error("Browser did not create a recording handle");
const generatedPath = await video.path();
await copyFile(generatedPath, videoPath);
await unlink(generatedPath);
await rm(tempVideoDir, { recursive: true, force: true });
console.log(`Screenshot: ${screenshotPath}`);
console.log(`Video: ${videoPath}`);
