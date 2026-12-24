#!/usr/bin/env node
// Reads the insights report a deployed Tells serves and fails when any window's report is older than allowed.
// The Worker rebuilds the report every six hours from its own scheduled job, so nothing in this repository
// produces it; this check is how a report that has stopped being rebuilt gets noticed.
// .github/workflows/insights-freshness.yml runs it once a day.

import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { WINDOWS } from "../src/insights.js";

const DEFAULT_ORIGIN = "https://tells.blowhorn.ai";
const DEFAULT_MAX_AGE_HOURS = 24;
const FETCH_TIMEOUT_MS = 30000;

const HELP = `Check that the Tells insights report is being rebuilt.

Fetches /api/insights for each window (${WINDOWS.join(", ")} days) from a deployed Tells and reports when each
was built. Exits 1 when a report is older than the allowed age, was never built, is switched off, or cannot be
read. A report is judged by its built_at time; one from a Worker that predates built_at is judged by its
as_of day instead.

Usage: node scripts/check-insights-freshness.mjs [--origin <url>] [--max-age-hours <hours>]

Options:
  --origin <url>           The site to read. Default: ${DEFAULT_ORIGIN}
  --max-age-hours <hours>  The oldest a report may be. Default: ${DEFAULT_MAX_AGE_HOURS}
  --help                   Show this text.

Examples:
  node scripts/check-insights-freshness.mjs
  node scripts/check-insights-freshness.mjs --max-age-hours 8
  node scripts/check-insights-freshness.mjs --origin http://127.0.0.1:8787   # a local "pnpm dev"

Exit codes: 0 every window is fresh, 1 a window is stale or unreadable, 2 a bad flag.`;

export function parseFreshnessArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      origin: { type: "string", default: DEFAULT_ORIGIN },
      "max-age-hours": { type: "string", default: String(DEFAULT_MAX_AGE_HOURS) },
      help: { type: "boolean", default: false }
    }
  });
  let origin;
  try {
    origin = new URL(values.origin).origin;
  } catch (_) {
    throw new Error(`--origin must be a URL such as ${DEFAULT_ORIGIN}, got "${values.origin}"`);
  }
  const maxAgeHours = Number(values["max-age-hours"]);
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
    throw new Error(`--max-age-hours must be a number above 0, got "${values["max-age-hours"]}"`);
  }
  return { origin, maxAgeHours, help: values.help };
}

// Judges one /api/insights body. Returns { ok, detail }; detail is one sentence for the log.
export function assessInsights(payload, now, maxAgeHours) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, detail: "the answer is not a JSON object" };
  }
  if (payload.enabled !== true) {
    return { ok: false, detail: "the report is switched off (enabled is not true): the Worker has no reports database" };
  }
  const maxAgeMs = maxAgeHours * 3600 * 1000;
  if (payload.built_at !== undefined) {
    const built = new Date(payload.built_at);
    if (Number.isNaN(built.getTime())) return { ok: false, detail: `built_at is not a time: ${JSON.stringify(payload.built_at)}` };
    const hours = Math.round(((now - built) / 3600000) * 10) / 10;
    return now - built <= maxAgeMs
      ? { ok: true, detail: `built ${hours} hours ago (${built.toISOString()})` }
      : { ok: false, detail: `built ${hours} hours ago (${built.toISOString()}), older than the ${maxAgeHours} hours allowed` };
  }
  if (typeof payload.as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.as_of)) {
    // A day has no hour, so the oldest day that could still be inside the allowed age passes.
    const oldest = new Date(now.getTime() - maxAgeMs).toISOString().slice(0, 10);
    return payload.as_of >= oldest
      ? { ok: true, detail: `as of ${payload.as_of} (no built_at; judged by day)` }
      : { ok: false, detail: `as of ${payload.as_of}, before ${oldest}: older than the ${maxAgeHours} hours allowed` };
  }
  return { ok: false, detail: "the report was never built: the answer has neither built_at nor as_of" };
}

export async function checkFreshness({ origin, maxAgeHours, now = new Date(), fetchImpl = fetch }) {
  const results = [];
  for (const days of WINDOWS) {
    const url = `${origin}/api/insights?window=${days}`;
    let result;
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      result = response.ok
        ? assessInsights(await response.json(), now, maxAgeHours)
        : { ok: false, detail: `${url} answered HTTP ${response.status}` };
    } catch (error) {
      // fetch reports every network failure as "fetch failed"; the reason is on the cause.
      const reason = [error?.message || String(error), error?.cause?.code || error?.cause?.message].filter(Boolean).join(": ");
      result = { ok: false, detail: `${url} could not be read: ${reason}` };
    }
    results.push({ window: days, ...result });
  }
  return results;
}

async function main(argv) {
  let options;
  try {
    options = parseFreshnessArgs(argv);
  } catch (error) {
    console.error(`${error.message}\n\n${HELP}`);
    return 2;
  }
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  const results = await checkFreshness(options);
  for (const result of results) {
    console.log(`${result.ok ? "fresh" : "STALE"}  ${options.origin} ${result.window}-day report: ${result.detail}`);
  }
  const stale = results.filter((result) => !result.ok);
  if (stale.length) {
    console.error(`${stale.length} of ${results.length} insights reports failed the check. The Worker's hourly scheduled job rebuilds them (src/worker.js, src/insights-store.js); see "Insights report" in README.md for what stops it.`);
    return 1;
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
