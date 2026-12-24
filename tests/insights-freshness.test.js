// Intent (issue 198): scripts/check-insights-freshness.mjs is how a live insights report that has stopped being
// rebuilt gets noticed. It must pass a report inside the allowed age and fail every other answer.
import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import worker from "../src/worker.js";
import { assessInsights, checkFreshness, parseFreshnessArgs } from "../scripts/check-insights-freshness.mjs";
import { createWorkerEnv } from "./worker-env.js";
import { createD1, createR2 } from "./d1-sqlite.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const hoursAgo = (hours) => new Date(NOW.getTime() - hours * 3600 * 1000).toISOString();

describe("judging one insights answer", () => {
  it("passes a report built inside the allowed age and fails an older one", () => {
    expect(assessInsights({ enabled: true, built_at: hoursAgo(7) }, NOW, 24)).toMatchObject({ ok: true });
    expect(assessInsights({ enabled: true, built_at: hoursAgo(24) }, NOW, 24)).toMatchObject({ ok: true });
    expect(assessInsights({ enabled: true, built_at: hoursAgo(25) }, NOW, 24)).toMatchObject({ ok: false, detail: expect.stringContaining("built 25 hours ago") });
    expect(assessInsights({ enabled: true, built_at: hoursAgo(7) }, NOW, 6)).toMatchObject({ ok: false });
  });

  it("judges a report without built_at by its day", () => {
    expect(assessInsights({ enabled: true, as_of: "2026-12-24" }, NOW, 24)).toMatchObject({ ok: true });
    expect(assessInsights({ enabled: true, as_of: "2026-12-23" }, NOW, 24)).toMatchObject({ ok: true });
    expect(assessInsights({ enabled: true, as_of: "2026-12-22" }, NOW, 24)).toMatchObject({ ok: false, detail: expect.stringContaining("as of 2026-12-22") });
  });

  it("prefers built_at, so a stale build with today's day still fails", () => {
    expect(assessInsights({ enabled: true, as_of: "2026-12-24", built_at: hoursAgo(30) }, NOW, 24).ok).toBe(false);
  });

  it("fails a report that is off, never built, or malformed", () => {
    expect(assessInsights({ enabled: false, empty: true, cards: [] }, NOW, 24)).toMatchObject({ ok: false, detail: expect.stringContaining("switched off") });
    expect(assessInsights({ enabled: true, empty: true, cards: [], sample: 0, window_days: 30 }, NOW, 24)).toMatchObject({ ok: false, detail: expect.stringContaining("never built") });
    expect(assessInsights({ enabled: true, built_at: "soon" }, NOW, 24).ok).toBe(false);
    expect(assessInsights([], NOW, 24).ok).toBe(false);
    expect(assessInsights(null, NOW, 24).ok).toBe(false);
  });
});

describe("checking a site", () => {
  const viaWorker = (env) => (url) => worker.fetch(new Request(url), env, {});

  it("passes every window of a Worker whose hourly job has just run", async () => {
    const env = createWorkerEnv({ REPORTS: createD1(), RAW: createR2() });
    await worker.scheduled({ scheduledTime: NOW.getTime() }, env, { waitUntil() {} });
    const results = await checkFreshness({ origin: "https://t.example", maxAgeHours: 24, now: new Date(NOW.getTime() + 3600 * 1000), fetchImpl: viaWorker(env) });
    expect(results.map((r) => [r.window, r.ok])).toEqual([[7, true], [30, true], [90, true]]);
  });

  it("fails every window once that build is over a day old, and before any build", async () => {
    const env = createWorkerEnv({ REPORTS: createD1(), RAW: createR2() });
    const unbuilt = await checkFreshness({ origin: "https://t.example", maxAgeHours: 24, now: NOW, fetchImpl: viaWorker(env) });
    expect(unbuilt.every((r) => !r.ok && /never built/.test(r.detail))).toBe(true);
    await worker.scheduled({ scheduledTime: NOW.getTime() }, env, { waitUntil() {} });
    const later = await checkFreshness({ origin: "https://t.example", maxAgeHours: 24, now: new Date(NOW.getTime() + 25 * 3600 * 1000), fetchImpl: viaWorker(env) });
    expect(later.map((r) => r.ok)).toEqual([false, false, false]);
  });

  it("fails a window that answers an error or cannot be reached", async () => {
    const down = await checkFreshness({ origin: "https://t.example", maxAgeHours: 24, now: NOW, fetchImpl: async () => new Response("no", { status: 503 }) });
    expect(down.every((r) => !r.ok && /HTTP 503/.test(r.detail))).toBe(true);
    const unreachable = await checkFreshness({ origin: "https://t.example", maxAgeHours: 24, now: NOW, fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); } });
    expect(unreachable.every((r) => !r.ok && /ENOTFOUND/.test(r.detail))).toBe(true);
  });
});

describe("the command", () => {
  const script = new URL("../scripts/check-insights-freshness.mjs", import.meta.url).pathname;

  it("reads its flags and refuses bad ones", () => {
    expect(parseFreshnessArgs([])).toMatchObject({ origin: "https://tells.blowhorn.ai", maxAgeHours: 24, help: false });
    expect(parseFreshnessArgs(["--origin", "http://127.0.0.1:8787/insights/", "--max-age-hours", "8"])).toMatchObject({ origin: "http://127.0.0.1:8787", maxAgeHours: 8 });
    expect(() => parseFreshnessArgs(["--max-age-hours", "0"])).toThrow(/--max-age-hours/);
    expect(() => parseFreshnessArgs(["--origin", "nowhere"])).toThrow(/--origin/);
    expect(() => parseFreshnessArgs(["--nope"])).toThrow();
  });

  it("prints help with examples, and exits 2 on a bad flag", () => {
    expect(execFileSync("node", [script, "--help"], { encoding: "utf8" })).toMatch(/Examples:[\s\S]*--max-age-hours 8/);
    expect(spawnSync("node", [script, "--max-age-hours", "abc"]).status).toBe(2);
  });

  it("exits 1 when the site cannot be read", () => {
    const run = spawnSync("node", [script, "--origin", "http://127.0.0.1:9"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/STALE {2}http:\/\/127\.0\.0\.1:9 7-day report/);
  });
});
