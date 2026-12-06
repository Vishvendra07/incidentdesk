import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const api = "http://localhost:4000";
const taskName = /Check DB load and slow query log/;
const queueKey = "incidentdesk:structured-writes:platform:u-avery";

type Task = { id: string; done: boolean; revision: number };
type PendingWrite = { idempotencyKey: string; expectedRevision: number; state: string };

test("recovers a queued task edit across an offline reload and reconnect", async ({ page }) => {
  await page.route(`${api}/incidents`, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const rows = await response.json();
    return route.fulfill({ response, json: rows.filter((row: { id: string }) => row.id === "INC-4827") });
  });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("structured-write-test-offline") === "true") {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: /Avery Kim/ }).click();
  await expect(page.getByRole("heading", { name: "Checkout latency elevated" })).toBeVisible();
  const readTask = async () => {
    const response = await page.context().request.get(`${api}/incidents/INC-4827`);
    expect(response.ok()).toBeTruthy();
    const data = await response.json();
    return data.tasks.find((task: Task) => task.id === "t1") as Task;
  };
  const readQueue = () => page.evaluate((key) => {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) as PendingWrite[] : [];
  }, queueKey);
  const saved = await readTask();
  const proposed = !saved.done;
  const apiPartition = `${api}/**`;
  const blockApi = (route: import("@playwright/test").Route) => route.abort("internetdisconnected");
  const observedWrites: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url() === `${api}/tasks/t1`) {
      observedWrites.push(request.url());
    }
  });

  try {
    await page.getByRole("tab", { name: "Tasks" }).click();
    const task = page.getByRole("checkbox", { name: taskName }).first();
    await expect(task).toBeEnabled();
    await expect(task).toBeChecked({ checked: saved.done });

    // The frontend stays reachable while its API is partitioned so the browser
    // can reload the app shell without removing the simulated offline state.
    await page.route(apiPartition, blockApi);
    await page.evaluate(() => {
      sessionStorage.setItem("structured-write-test-offline", "true");
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      window.dispatchEvent(new Event("offline"));
    });
    await task.setChecked(proposed);
    await expect.poll(async () => (await readQueue()).length).toBe(1);
    const [pending] = await readQueue();
    expect(pending.expectedRevision).toBe(saved.revision);
    expect(pending.state).toBe("pending");
    expect(pending.idempotencyKey).toMatch(/^[a-f\d-]{36}$/);
    expect(await readTask()).toEqual(saved);
    expect(observedWrites).toHaveLength(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Checkout latency elevated" })).toBeVisible();
    await page.getByRole("tab", { name: "Tasks" }).click();
    await expect(page.getByRole("checkbox", { name: taskName }).first()).toBeChecked({ checked: proposed });
    expect((await readQueue())[0]).toEqual(pending);
    expect(observedWrites).toHaveLength(0);

    await page.unroute(apiPartition, blockApi);
    const pendingResponse = page.waitForResponse((response) =>
      response.request().method() === "PATCH"
      && response.url() === `${api}/tasks/t1`
      && response.status() === 200,
    );
    await page.evaluate(() => {
      sessionStorage.removeItem("structured-write-test-offline");
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
      window.dispatchEvent(new Event("online"));
    });
    const response = await pendingResponse;
    expect(await response.request().headerValue("idempotency-key")).toBe(pending.idempotencyKey);
    expect(response.request().postDataJSON()).toEqual({ done: proposed, expectedRevision: saved.revision });
    expect((await response.json()).revision).toBe(saved.revision + 1);
    await expect.poll(async () => (await readQueue()).length).toBe(0);
    expect(await readTask()).toMatchObject({ id: saved.id, done: proposed, revision: saved.revision + 1 });
  } finally {
    await page.unroute(apiPartition, blockApi);
    const current = await readTask();
    if (current.revision === saved.revision + 1 && current.done === proposed) {
      const restored = await page.context().request.patch(`${api}/tasks/t1`, {
        headers: { "Idempotency-Key": randomUUID() },
        data: { done: saved.done, expectedRevision: current.revision },
      });
      expect(restored.ok()).toBeTruthy();
    }
  }
});
