import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";

for (const stalledCount of [1, 5]) {
  test(`the inspection finishes when ${stalledCount} latency sample(s) time out`, async ({ page }) => {
    let requests = 0;
    // Accept the connections without sending headers. The browser must time
    // out on its own before it can send the report to the real local Worker.
    const server = createServer((request) => {
      requests += 1;
      request.resume();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const stallOrigin = `http://127.0.0.1:${server.address().port}`;

    try {
      await page.route("https://edns.ip-api.com/**", (route) => route.abort());
      await page.route("**/api/ping?*", (route) => {
        const ping = new URL(route.request().url());
        return route.continue({ url: new URL(ping.pathname + ping.search, stallOrigin).href });
      }, { times: stalledCount });
      await page.goto("/?collect=off", { waitUntil: "domcontentloaded" });

      const rawReport = page.locator("#jsonOut");
      await expect(rawReport).toContainText('"ok": true', { timeout: 18_000 });
      const report = JSON.parse(await rawReport.textContent());
      const available = Array.from({ length: 5 - stalledCount }, () => expect.any(Number));
      const missing = Array(stalledCount).fill(null);
      expect(requests).toBe(stalledCount);
      expect(report.client.network.ping.timingsMs).toEqual([...missing, ...available]);
      expect(report.client.network.ping.medianMs).toEqual(stalledCount === 5 ? null : expect.any(Number));
      await expect(page.locator("#verdictWord")).not.toHaveText("In progress");
      await expect(page.locator("#runBtn")).toBeEnabled();
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
}
