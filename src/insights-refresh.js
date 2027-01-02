import { HttpError, json, readJsonBody } from "./http.js";
import { WINDOWS } from "./insights.js";
import { purgeInsightsCache } from "./insights-cache.js";
import { insightsRebuildDue, refreshInsights } from "./insights-store.js";
import { compactReports, pruneReports, readBudgetState } from "./report-store.js";
import { pruneShares } from "./share.js";
import { validateInsightsRefreshRequest } from "../public/generated/validate-insights-refresh-request.js";
import { validateInsightsRefreshResponse } from "../public/generated/validate-insights-refresh-response.js";

const NO_STORE = { "Cache-Control": "no-store" };
const SCHEMA_FAILURE = { ok: false, error: "Insights refresh response failed its schema" };

// Hashes both strings, then compares the digests, so a length or prefix mismatch cannot return early
// and the compare is fixed at 32 bytes. Workers provide crypto.subtle.timingSafeEqual. It has to be
// called as a method: detaching it throws Illegal invocation. Node's Web Crypto does not provide it,
// so the tests and any runtime without it walk every byte of the two digests.
export async function secretsEqual(left, right) {
  const encoder = new TextEncoder();
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(left))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(right)))
  ]);
  return digestEqual(new Uint8Array(leftDigest), new Uint8Array(rightDigest));
}

function digestEqual(left, right) {
  if (typeof crypto.subtle.timingSafeEqual === "function") return crypto.subtle.timingSafeEqual(left, right) === true;
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export function bearerToken(header) {
  if (typeof header !== "string") return "";
  const match = /^Bearer[ \t]+(\S+)\s*$/i.exec(header);
  return match ? match[1] : "";
}

function clip(message) {
  const text = String(message || "").trim().slice(0, 200);
  return text || "Insights refresh failed";
}

// Validates before sending. A body that does not match the schema is replaced by a fixed error, so a
// bug cannot ship report contents or an unexpected field.
export function insightsRefreshResponse(body, status, headers = {}) {
  if (validateInsightsRefreshResponse(body)) return json(body, status, { ...NO_STORE, ...headers });
  console.error(SCHEMA_FAILURE.error, validateInsightsRefreshResponse.errors);
  return json(SCHEMA_FAILURE, 500, NO_STORE);
}

const COMPACTION_BEHIND = "Insights compaction is still behind, so the report was not rebuilt";

// Prune before compaction when a rebuild is due. A failed compaction stops
// publication, and the next attempt continues from the rows this one committed.
async function compactBeforeRebuild(env, now) {
  await pruneShares(env, now);
  await pruneReports(env, now);
  return compactReports(env, now);
}

async function budgetOffResponse(env) {
  return insightsRefreshResponse({ ok: false, rebuilt: false, skipped: "budget-off", windows: await readWindowBuiltAts(env) }, 503);
}

async function readWindowBuiltAts(env) {
  if (!env?.REPORTS) return [];
  const windows = [];
  for (const days of WINDOWS) {
    const row = await env.REPORTS.prepare("SELECT built_at FROM insights_snapshot WHERE window = ?").bind(days).first();
    if (typeof row?.built_at === "string") windows.push({ window: days, built_at: row.built_at });
  }
  return windows;
}

async function performInsightsRefresh(request, env, cache, now) {
  // Trim so a secret pasted with a trailing newline still matches the bearer. Empty after trim is unset:
  // an empty secret must not become a usable token.
  const secret = typeof env?.INSIGHTS_REFRESH_SECRET === "string" ? env.INSIGHTS_REFRESH_SECRET.trim() : "";
  if (secret.length === 0) {
    return insightsRefreshResponse({ ok: false, error: "Insights refresh is not configured" }, 503);
  }
  // Missing and wrong tokens take the same compare, then the same response.
  const provided = bearerToken(request.headers.get("authorization"));
  if (!await secretsEqual(provided, secret)) {
    return insightsRefreshResponse({ ok: false, error: "Unauthorized" }, 401);
  }
  const posted = await readJsonBody(request, 1024);
  const requestBody = posted === null ? {} : posted;
  if (!validateInsightsRefreshRequest(requestBody)) {
    return insightsRefreshResponse({ ok: false, error: "Insights refresh takes an empty JSON object" }, 400);
  }
  // Same budget gate as the scheduled job: when writes are stopped (mode off, or the ledger cannot be read),
  // the refresh does not scan or write either.
  const budget = await readBudgetState(env, now);
  if (budget.skipped === "no-db") {
    return insightsRefreshResponse({ ok: false, rebuilt: false, skipped: "no-db", windows: [] }, 503);
  }
  if (budget.skipped || budget.mode === "off") return budgetOffResponse(env);
  // Same six-hour guard as refreshInsights. Inside it, do not compact: the expensive scan is not due.
  // Outside it, include waiting reports and catch up retention before publishing. Compaction is capped
  // at eight batches; rows left from before this hour mean the snapshot would claim a freshness the
  // aggregates do not have, so publish nothing and let the next attempt continue.
  if ((await insightsRebuildDue(env, now)).due) {
    const compacted = await compactBeforeRebuild(env, now);
    if (compacted?.skipped === "no-db") {
      return insightsRefreshResponse({ ok: false, rebuilt: false, skipped: "no-db", windows: [] }, 503);
    }
    if (compacted?.skipped || compacted?.mode === "off") return budgetOffResponse(env);
    if (compacted?.pending) return insightsRefreshResponse({ ok: false, error: COMPACTION_BEHIND }, 503);
  }
  const result = await refreshInsights(env, now);
  if (result?.skipped) {
    // Built inside the six-hour window: nothing to write, but purge anyway so a cached older copy is dropped.
    await purgeInsightsCache(new URL(request.url).origin, cache);
    return insightsRefreshResponse({
      ok: true,
      rebuilt: false,
      skipped: result.skipped,
      windows: await readWindowBuiltAts(env)
    }, 200);
  }
  // Purge after the write, so a read that misses cannot put the previous snapshot back afterwards
  // without racing the delete. A purge that throws fails the call: the cached report would still be the old one.
  await purgeInsightsCache(new URL(request.url).origin, cache);
  return insightsRefreshResponse({
    ok: true,
    rebuilt: true,
    skipped: null,
    windows: await readWindowBuiltAts(env)
  }, 200);
}

export async function handleInsightsRefresh(request, env, cache, now = new Date()) {
  try {
    return await performInsightsRefresh(request, env, cache, now);
  } catch (error) {
    if (!(error instanceof HttpError)) console.error("Insights refresh failed", error);
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : "Insights refresh failed";
    return insightsRefreshResponse({ ok: false, error: clip(message) }, status);
  }
}
