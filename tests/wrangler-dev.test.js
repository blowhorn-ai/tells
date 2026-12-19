// Intent: `pnpm dev` (wrangler dev) starts the Worker from the repository's wrangler.json. The Node stand-in that the
// other tests and the e2e server use imports src/worker.js directly, so it cannot see what workerd refuses at
// startup, such as a named export of the main module that is not a handler.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_startWorker } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const config = fileURLToPath(new URL("../wrangler.json", import.meta.url));

// worker.ready resolves once wrangler's proxy listens; bundling and workerd startup finish later, and the first
// request waits for them (over 10 s on a busy machine). A startup failure leaves that request waiting, so the dev
// environment's error event ends the wait instead.
function firstResponse(worker, url) {
  const startupFailed = new Promise((_, reject) => {
    worker.raw.once("error", (event) => {
      reject(event instanceof Error ? event : (event.cause ?? new Error(`${event.source}: ${event.reason}`)));
    });
  });
  return Promise.race([worker.fetch(url), startupFailed]);
}

describe("wrangler dev with the repository config", () => {
  let worker;
  let persist;
  let ping;

  beforeAll(async () => {
    // Local D1 and R2 state goes to a throwaway folder, so a developer's own .wrangler/state is left alone.
    persist = mkdtempSync(join(tmpdir(), "tells-wrangler-dev-"));
    worker = await unstable_startWorker({
      config,
      dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist, logLevel: "none" }
    });
    ping = await firstResponse(worker, "http://127.0.0.1/api/ping");
  }, 60_000);

  afterAll(async () => {
    await worker?.dispose();
    if (persist) rmSync(persist, { recursive: true, force: true });
  });

  it("starts under workerd and answers GET /api/ping", async () => {
    expect(ping.status).toBe(200);
    expect((await ping.json()).ok).toBe(true);
  });
});
