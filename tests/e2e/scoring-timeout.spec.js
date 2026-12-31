import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";

for (const phase of ["headers", "body"]) {
  test(`can retry when the scoring response stalls before finishing its ${phase}`, async ({ page }) => {
    test.setTimeout(45_000);
    let startResponse;
    const started = new Promise((resolve) => { startResponse = resolve; });
    const server = createServer((request, response) => {
      request.resume();
      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST",
          "Access-Control-Allow-Headers": "*"
        }).end();
        return;
      }
      if (phase === "body") {
        response.writeHead(200, {
          "Access-Control-Allow-Origin": "*",
          "Content-Type": "application/json"
        });
        response.write('{"ok":');
      }
      startResponse();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const stalledUrl = `http://127.0.0.1:${server.address().port}/api/report`;

    try {
      // Send only the first scoring request to the stalled response. The retry
      // uses the real local Worker and runs in the same page.
      await page.route("**/api/report", (route) => route.continue({ url: stalledUrl }), { times: 1 });
      const headers = phase === "body"
        ? page.waitForResponse((response) => response.url().endsWith("/api/report") && response.status() === 200)
        : null;
      await page.goto("/?collect=off");
      await started;
      if (headers) await headers;
      const run = page.locator("#runBtn");
      await expect(run).toBeDisabled();
      await expect(page.locator("#status")).toContainText("Scoring took too long. Run the inspection again.", { timeout: 19_000 });
      await expect(page.locator("#verdictWord")).toHaveText("Not scored");
      await expect(run).toBeEnabled();

      const retry = page.waitForResponse((response) => response.url() === new URL("/api/report", page.url()).href);
      await run.click();
      const response = await retry;
      expect(await response.json()).toMatchObject({ ok: true });
      await expect(page.locator("#downloadBtn")).toBeEnabled();
      await expect(run).toBeEnabled();
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
}
