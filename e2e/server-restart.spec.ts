import { expect, test } from "@playwright/test";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";

const repo = process.cwd();
const api = "http://localhost:4000";
const output = new WeakMap<ChildProcess, string>();

async function waitForApi(child: ChildProcess) {
  for (let i = 0; i < 240; i += 1) {
    if (child.exitCode !== null)
      throw new Error(`API exited with ${child.exitCode}`);
    try {
      const response = await fetch(`${api}/incidents`);
      if (response.status === 401) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `API did not become ready within 60 seconds: ${output.get(child)}`,
  );
}

function startApi() {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "server/index.ts"],
    {
      cwd: repo,
      env: {
        ...process.env,
        DATABASE_URL:
          process.env.DATABASE_URL ??
          "postgres://incident:incident@localhost:5433/incidentdesk",
        JWT_SECRET: process.env.JWT_SECRET ?? "local-demo-secret-change-me",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  output.set(child, "");
  child.stdout?.on("data", (data) =>
    output.set(child, `${output.get(child)}${data}`),
  );
  child.stderr?.on("data", (data) =>
    output.set(child, `${output.get(child)}${data}`),
  );
  return child;
}

async function restartApi(child: ChildProcess) {
  child.kill();
  await Promise.race([
    once(child, "exit"),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("API did not stop")), 10000),
    ),
  ]);
  let available = true;
  for (let i = 0; i < 40; i += 1) {
    try {
      await fetch(`${api}/incidents`, { signal: AbortSignal.timeout(300) });
    } catch {
      available = false;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (available) throw new Error("Old API process still owns port 4000");
  const replacement = startApi();
  await waitForApi(replacement);
  return replacement;
}

test("recovers an acknowledged document edit after API and collaboration restart", async ({
  page,
}) => {
  const preexisting = await fetch(`${api}/incidents`).catch(() => null);
  expect(
    preexisting,
    "Port 4000 must be free before the restart test",
  ).toBeNull();
  let child = startApi();
  try {
    await waitForApi(child);
    await page.goto("/");
    await page.getByRole("button", { name: /Avery Kim/ }).click();
    await expect(page.locator(".ProseMirror h2")).toBeVisible();
    const marker = `restart-proof-${Date.now()}`;
    await page.locator(".ProseMirror").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(` ${marker}`);
    await expect(page.locator(".ProseMirror")).toContainText(marker);
    await expect(page.locator(".save-status")).toContainText(
      "Saved to server",
      {
        timeout: 15000,
      },
    );

    child = await restartApi(child);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator(".ProseMirror")).toContainText(marker, {
      timeout: 20000,
    });
    await expect(page.getByText("● Live")).toBeVisible({ timeout: 15000 });
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        once(child, "exit"),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
  }
});
