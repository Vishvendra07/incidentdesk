import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test("sign in and render incident response workspace", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Avery Kim/ }).click();
  const incidentHeading = page.getByRole("heading", {
    name: "Checkout latency elevated",
  });
  await expect(incidentHeading).toBeVisible();
  await expect(incidentHeading).toBeFocused();
  await expect(
    page.getByRole("tab", { name: "Investigation" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("region", { name: "Collaborative investigation document" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Responders" })).toBeVisible();
  await page.getByRole("tab", { name: "Tasks" }).click();
  await expect(
    page.getByText("Check DB load and slow query log").first(),
  ).toBeVisible();
});
test("shows seeded team choice before sign-in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Commerce team · demo access")).toBeVisible();
  await expect(
    page.getByText("Platform team · demo access").first(),
  ).toBeVisible();
});
test("three responders converge, reload, and keep one seeded document", async ({
  browser,
}) => {
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
    browser.newContext(),
  ]);
  const pages = await Promise.all(contexts.map((c) => c.newPage()));
  for (const page of pages) {
    await page.goto("/");
    await page.getByRole("button", { name: /Avery Kim/ }).click();
    await expect(
      page.getByRole("region", {
        name: "Collaborative investigation document",
      }),
    ).toBeVisible();
    await expect(page.locator(".ProseMirror")).toContainText(
      "Checkout p95 latency increased",
    );
  }
  await pages[0].locator(".ProseMirror").click();
  await pages[0].keyboard.press("Control+End");
  await pages[0].keyboard.type(" responder-one");
  await pages[1].locator(".ProseMirror").click();
  await pages[1].keyboard.press("Control+End");
  await pages[1].keyboard.type(" responder-two");
  for (const page of pages)
    await expect(page.locator(".ProseMirror")).toContainText("responder-one", {
      timeout: 10000,
    });
  for (const page of pages)
    await expect(page.locator(".ProseMirror")).toContainText("responder-two", {
      timeout: 10000,
    });
  await pages[2].reload({ waitUntil: "domcontentloaded" });
  await expect(pages[2].locator(".ProseMirror")).toContainText("responder-one");
  await expect(pages[2].locator(".ProseMirror")).toContainText("responder-two");
  await expect(
    pages[2].getByRole("heading", { name: "Investigation", exact: true }),
  ).toHaveCount(1);
  await expect(pages[2].locator(".ProseMirror h2")).toHaveCount(1);
  await expect(pages[2].locator(".ProseMirror h3")).toHaveCount(2);
  await Promise.all(contexts.map((c) => c.close()));
});
test("keeps local edits through offline reload and sync", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Avery Kim/ }).click();
  await expect(page.locator(".ProseMirror")).toContainText(
    "Checkout p95 latency increased",
  );
  await page.context().setOffline(true);
  await expect(page.getByText("○ Offline")).toBeVisible();
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" offline-recovery");
  await expect(page.locator(".ProseMirror")).toContainText("offline-recovery");
  await expect(page.locator(".save-status")).toHaveAttribute(
    "role",
    "status",
  );
  await expect(page.locator(".save-status")).toHaveAttribute(
    "aria-live",
    "polite",
  );
  await expect(page.locator(".save-status")).toContainText("Saved locally");
  await page.context().setOffline(false);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText("offline-recovery", {
    timeout: 15000,
  });
});
test("same-tenant observer cannot change a task", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Casey Park/ }).click();
  await expect(
    page.getByRole("heading", { name: "Checkout latency elevated" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Tasks" }).click();
  await expect(page.getByRole("checkbox").first()).toBeDisabled();
  const response = await page
    .context()
    .request.patch("http://localhost:4000/tasks/t1", { data: { done: true } });
  expect(response.status()).toBe(403);
  const incident = await page
    .context()
    .request.get("http://localhost:4000/incidents/INC-4827");
  const data = await incident.json();
  expect(data.tasks.find((task: { id: string }) => task.id === "t1").done).toBe(
    false,
  );
});
test("virtualizes and pages across 100,000 log records", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Avery Kim/ }).click();
  await page.getByRole("tab", { name: "Logs" }).click();
  const table = page.getByRole("table", { name: "Incident logs" });
  await expect(table).toHaveAttribute("aria-rowcount", "100001");
  const scroll = page.locator(".log-scroll");
  await expect(page.locator(".log-count")).toContainText(
    "200 of 100,000 loaded",
  );
  const heap = async () =>
    page.evaluate(
      () =>
        (performance as Performance & { memory?: { usedJSHeapSize: number } })
          .memory?.usedJSHeapSize ?? null,
    );
  const heapBeforeScroll = await heap();
  const scrollStarted = performance.now();
  await scroll.evaluate((el) => {
    el.scrollTop = 38 * 50000;
  });
  const middleRow = page.locator('[aria-rowindex="50002"]');
  await expect(middleRow).toBeVisible();
  await expect(middleRow).not.toContainText("Loading record", {
    timeout: 10000,
  });
  const scrollMs = performance.now() - scrollStarted;
  const mounted = await page.locator(".log-row").count();
  expect(mounted).toBeLessThan(60);
  const heapAfterScroll = await heap();
  const started = performance.now();
  await page
    .getByRole("textbox", { name: "Filter logs" })
    .fill("order-worker");
  await expect(page.locator(".log-count")).toHaveAttribute("role", "status");
  await expect(page.locator(".log-count")).toContainText(
    "matches in loaded records",
  );
  const filterMs = performance.now() - started;
  expect(filterMs).toBeLessThan(1500);
  const heapAfterFilter = await heap();
  await page
    .getByRole("textbox", { name: "Filter logs" })
    .fill("no-such-log");
  await expect(page.getByRole("status")).toHaveText(
    "Showing 0 matches in loaded records",
  );
  test.info().annotations.push({
    type: "log-explorer-measurement",
    description: JSON.stringify({
      filterMs: Math.round(filterMs),
      scrollMs: Math.round(scrollMs),
      heapBeforeScroll,
      heapAfterScroll,
      heapAfterFilter,
      mountedRows: mounted,
    }),
  });
});
test("has no axe violations in the selected WCAG rule tags", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.goto("/");
  await page.getByRole("button", { name: /Avery Kim/ }).click();
  await expect(
    page.getByRole("heading", { name: "Checkout latency elevated" }),
  ).toBeVisible();
  await expect(page.locator(".ProseMirror h2")).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
      "wcag22a",
      "wcag22aa",
    ])
    .analyze();
  expect(
    results.violations,
    JSON.stringify(
      results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => n.target),
      })),
      null,
      2,
    ),
  ).toEqual([]);
});
test("keyboard can enter the incident and switch to logs", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /Avery Kim/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Checkout latency elevated" }),
  ).toBeVisible();
  const logsTab = page.getByRole("tab", { name: "Logs" });
  await logsTab.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("table", { name: "Incident logs" }),
  ).toBeVisible();
});
