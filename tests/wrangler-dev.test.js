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

describe("wrangler dev with the repository config", () => {
  let worker;
  let persist;

  beforeAll(async () => {
    // Local D1 and R2 state goes to a throwaway folder, so a developer's own .wrangler/state is left alone.
    persist = mkdtempSync(join(tmpdir(), "tells-wrangler-dev-"));
    worker = await unstable_startWorker({
      config,
      dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist, logLevel: "none" }
    });
    await worker.ready;
  }, 60_000);

  afterAll(async () => {
    await worker?.dispose();
    if (persist) rmSync(persist, { recursive: true, force: true });
  });

  it("starts under workerd and answers GET /api/ping", async () => {
    const response = await worker.fetch("http://127.0.0.1/api/ping");
    expect(response.status).toBe(200);
    expect((await response.json()).ok).toBe(true);
  });
});
