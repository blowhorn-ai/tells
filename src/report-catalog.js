// The reports catalog: a redacted record of each visitor report, kept so the checks can be reported on later.
// Redaction is an allow list. Nothing is copied that is not named here: no IP address, no headers, no WebRTC
// candidates, no fingerprint values, no URLs and no referrer. Extension discovery is not named here either:
// no product names, ids, URLs, categories, insight text, or scheme URLs. The exception is a browser agent
// (src/agent-identity.js): the row names it, because identifying agents is what the test is for. Otherwise the one trace is the daily counters
// that persistReport adds to agg_counts (src/extension-counts.js): catalog product ids and a run count, no row.

import catalog from "../schemas/check-catalog.json" with { type: "json" };
import { BUDGET, computeMode } from "./report-budget.js";
import { EXT_PRODUCT_DIM, EXT_RUN_DIM, extensionCounters } from "./extension-counts.js";

export const RETENTION_DAYS = 90; // the longest retention; report-budget.js shortens it when the budget fills

// Reasons the catalog scores at 0 points are info rows, not tells, so the tell counts leave them out.
export const INFO_REASONS = new Set(
  catalog.checks.flatMap((check) => check.reasons || []).filter((reason) => reason.points === 0).map((reason) => reason.id)
);
export const COLLECT_HEADER = "x-tells-collect";
export const RUN_HEADER = "x-tells-run";

const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPT_OUT_TTL_MS = 24 * 60 * 60 * 1000;
const OPT_OUT_WRITES = 3; // marker, ledger update and eventual prune
const REMOVE_REPORT_WRITES = 2;

export function validRunId(value) {
  return typeof value === "string" && RUN_ID_PATTERN.test(value);
}

// A visitor who set the opt-out is not collected. Collection is on until they do: the page and the CLI send
// X-Tells-Collect: off. The Sec-GPC signal is deliberately ignored.
export function collectionOptedOut(request) {
  const collect = String(request.headers.get(COLLECT_HEADER) || "").trim().toLowerCase();
  return collect === "off" || collect === "0" || collect === "false";
}

export function uaFamily(userAgent) {
  const ua = String(userAgent || "");
  const pick = (re, name) => {
    const match = ua.match(re);
    return match ? `${name} ${match[1]}` : null;
  };
  return (
    pick(/\b(?:Edg|EdgA|EdgiOS)\/(\d+)/, "Edge") ||
    pick(/\bOPR\/(\d+)/, "Opera") ||
    pick(/\b(?:Firefox|FxiOS)\/(\d+)/, "Firefox") ||
    pick(/\b(?:Chrome|Chromium|CriOS)\/(\d+)/, "Chrome") ||
    pick(/\bVersion\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//, "Safari") ||
    (/\bHeadlessChrome\b/.test(ua) ? "HeadlessChrome" : null) ||
    "Other"
  );
}

export function osFamily(userAgent) {
  const ua = String(userAgent || "");
  if (/Windows/i.test(ua)) return "Windows";
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
  if (/Mac OS X|Macintosh/i.test(ua)) return "macOS";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  if (/Linux|X11/i.test(ua)) return "Linux";
  return "Other";
}

function asnClass(server) {
  const heuristic = server?.datacenterHeuristic;
  if (heuristic?.isLikelyDatacenter === true) return "datacenter";
  if (heuristic && heuristic.isLikelyDatacenter === false) return "other";
  return "unknown";
}

function short(value, max) {
  return typeof value === "string" ? value.slice(0, max) : null;
}

export function redactReport(report, runId, now = new Date()) {
  const verdict = report?.verdict || {};
  const server = report?.server || {};
  const reasons = Array.isArray(verdict.reasons)
    ? verdict.reasons.slice(0, 50).map((reason) => ({
        id: short(reason?.id, 64),
        severity: short(reason?.severity, 16),
        points: Number.isFinite(reason?.points) ? reason.points : null
      }))
    : [];
  const detections = Array.isArray(report?.detections)
    ? report.detections.slice(0, 50).map((row) => ({ name: short(row?.name, 64), status: short(row?.status, 24) }))
    : [];
  const received = now.toISOString();
  const expires = new Date(now.getTime() + RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return {
    run_id: runId,
    received_at: received,
    received_day: received.slice(0, 10),
    expires_at: expires,
    schema_version: Number.isInteger(report?.schema_version) ? report.schema_version : null,
    catalog_version: catalog.catalog_version,
    score: Number.isFinite(verdict.score) ? verdict.score : null,
    classification: short(verdict.classification, 32),
    risk: short(verdict.risk, 16),
    reasons: JSON.stringify(reasons),
    detections: JSON.stringify(detections),
    ua_family: uaFamily(server.userAgent),
    os_family: osFamily(server.userAgent),
    country: typeof server.cf?.country === "string" ? server.cf.country.slice(0, 2).toUpperCase() : null,
    asn_class: asnClass(server),
    interaction_completed: report?.client?.interaction?.task?.completed === true ? 1 : 0,
    // Built by the Worker from fixed names, plus bounded claims. The one place an extension is named on a row.
    agent: storedAgent(report?.agent),
    // Only a flagged agent has one (src/agent-recognition.js).
    agent_code: report?.recognition?.code ?? null
  };
}

// An agent that is only installed is not stored: the row names one seen driving the page, or what was claimed.
function storedAgent(agent) {
  const observed = (agent?.observed || []).filter((row) => row.driving);
  const claimed = agent?.claimed || [];
  return observed.length || claimed.length ? JSON.stringify({ observed, claimed }) : null;
}

// What a later reading of the same run may change. The time it arrived, and so its retention, stays.
const REREAD = ["score", "classification", "risk", "reasons", "detections", "interaction_completed", "agent", "agent_code"];

// The page runs again under the same run id when a trace shows up after the verdict. The visit keeps one row,
// so it is counted once (the insert is ignored, and every counter hangs off it) and forgotten in one request.
// The ledger statement counts the rewrite only when a value differed.
function rereadStatements(env, period, row) {
  const values = REREAD.map((column) => row[column]);
  return [
    env.REPORTS.prepare(
      `UPDATE reports SET ${REREAD.map((column) => `${column} = ?`).join(", ")} WHERE run_id = ? AND (${REREAD.map((column) => `${column} IS NOT ?`).join(" OR ")})`
    ).bind(...values, row.run_id, ...values),
    env.REPORTS.prepare(
      `INSERT INTO ledger (period, d1_writes) SELECT ?, 2 WHERE changes() > 0
       ON CONFLICT(period) DO UPDATE SET d1_writes = d1_writes + 2`
    ).bind(period)
  ];
}

const COLUMNS = [
  "run_id", "received_at", "received_day", "expires_at", "schema_version", "catalog_version", "score",
  "classification", "risk", "reasons", "detections", "ua_family", "os_family", "country", "asn_class",
  "interaction_completed", "agent", "agent_code"
];

function dayOf(now) {
  return now.toISOString().slice(0, 10);
}

// Reads today's ledger row and the raw bytes held. Returns null when either cannot be read: the caller then
// writes nothing (fail closed).
export async function readUsage(env, now = new Date()) {
  try {
    const day = (await env.REPORTS.prepare("SELECT accepted, d1_writes FROM ledger WHERE period = ?")
      .bind(dayOf(now)).first()) || { accepted: 0, d1_writes: 0 };
    const held = await env.REPORTS.prepare("SELECT v FROM state WHERE k = 'raw_held_bytes'").first();
    return {
      disabled: String(env.COLLECT_DISABLED || "") === "1",
      ledgerOk: true,
      day,
      rawBytes: held?.v || 0,
      monthClassA: 0
    };
  } catch (error) {
    console.error("Usage ledger could not be read", error);
    return null;
  }
}

export async function currentMode(env, now = new Date()) {
  if (!env?.REPORTS) return "off";
  const usage = await readUsage(env, now);
  return usage ? computeMode(usage) : "off";
}

// The ledger row follows the row insert in the same batch: `changes()` is the insert's result, so a retried run
// (insert ignored) is not counted twice, and a failure rolls both back.
function ledgerAfterInsert(env, period, writes) {
  return env.REPORTS.prepare(
    `INSERT INTO ledger (period, accepted, d1_writes) SELECT ?, 1, ? WHERE changes() > 0
     ON CONFLICT(period) DO UPDATE SET accepted = accepted + 1, d1_writes = d1_writes + excluded.d1_writes`
  ).bind(period, writes);
}

// The extension counters follow the ledger statement in the same batch. Each is guarded by changes(): the ledger
// statement changes one row only when the insert stored the run, so a retried run adds nothing, and a failure
// rolls the whole batch back. Each counter is one more row written, so it is added to the ledger.
function extensionStatements(env, period, report) {
  const { ran, products } = extensionCounters(report);
  if (!ran) return { statements: [], writes: 0 };
  const keys = [[EXT_RUN_DIM, "all"], ...products.map((id) => [EXT_PRODUCT_DIM, id])];
  return {
    writes: keys.length,
    statements: keys.map(([dim, k]) => env.REPORTS.prepare(
      `INSERT INTO agg_counts (day, dim, k, n) SELECT ?, ?, ?, 1 WHERE changes() > 0
       ON CONFLICT(day, dim, k) DO UPDATE SET n = n + 1`
    ).bind(period, dim, k))
  };
}

// Returns "stored", "counted", or false.
export async function persistReport(env, report, runId, now = new Date()) {
  if (!env?.REPORTS || !validRunId(runId)) return false;
  try {
    const mode = await currentMode(env, now);
    if (mode === "off") return false;
    const period = dayOf(now);
    if (mode === "count") {
      const counted = await env.REPORTS.prepare(
        `INSERT INTO ledger (period, accepted, counted, d1_writes)
         SELECT ?, 1, 1, 1 WHERE NOT EXISTS (SELECT 1 FROM report_opt_outs WHERE run_id = ?)
         ON CONFLICT(period) DO UPDATE SET accepted = accepted + 1, counted = counted + 1, d1_writes = d1_writes + 1`
      ).bind(period, runId).run();
      return counted.meta.changes > 0 ? "counted" : false;
    }
    const row = redactReport(report, runId, now);
    const marks = COLUMNS.map(() => "?").join(", ");
    const ext = extensionStatements(env, period, report);
    const [inserted] = await env.REPORTS.batch([
      // Check the opt-out in the insert itself so a concurrent forget cannot
      // slip between a read of the marker and the report write.
      env.REPORTS.prepare(`INSERT OR IGNORE INTO reports (${COLUMNS.join(", ")})
        SELECT ${marks} WHERE NOT EXISTS (SELECT 1 FROM report_opt_outs WHERE run_id = ?)`)
        .bind(...COLUMNS.map((column) => row[column]), runId),
      ledgerAfterInsert(env, period, BUDGET.writesPerReport + ext.writes),
      ...ext.statements,
      ...rereadStatements(env, period, row)
    ]);
    if (inserted.meta.changes > 0) return "stored";
    const existing = await env.REPORTS.prepare("SELECT 1 FROM reports WHERE run_id = ?").bind(runId).first();
    return existing ? "stored" : false;
  } catch (_) {
    return false;
  }
}

// Record the opt-out and remove any catalog row in one transaction. The marker
// blocks a pending write even if it has no row yet. Aggregates and data already
// written to R2 follow their existing retention.
export async function forgetReport(env, runId, now = new Date()) {
  if (!env?.REPORTS || !validRunId(runId)) return false;
  const period = dayOf(now);
  const expiresAt = new Date(now.getTime() + OPT_OUT_TTL_MS).toISOString();
  try {
    await env.REPORTS.batch([
      env.REPORTS.prepare(
        `INSERT INTO report_opt_outs (run_id, expires_at) SELECT ?, ?
         WHERE COALESCE((SELECT d1_writes FROM ledger WHERE period = ?), 0) <= ?
         ON CONFLICT(run_id) DO UPDATE SET expires_at = excluded.expires_at
         WHERE report_opt_outs.expires_at < excluded.expires_at`
      ).bind(runId, expiresAt, period, BUDGET.dailyD1Writes - OPT_OUT_WRITES - REMOVE_REPORT_WRITES),
      env.REPORTS.prepare(
        `INSERT INTO ledger (period, d1_writes) SELECT ?, ? WHERE changes() > 0
         ON CONFLICT(period) DO UPDATE SET d1_writes = d1_writes + excluded.d1_writes`
      ).bind(period, OPT_OUT_WRITES),
      // Honor removal of an existing row even if the budget bars a new marker.
      env.REPORTS.prepare("DELETE FROM reports WHERE run_id = ?").bind(runId),
      env.REPORTS.prepare(
        `INSERT INTO ledger (period, removed, d1_writes) SELECT ?, 1, ? WHERE changes() > 0
         ON CONFLICT(period) DO UPDATE SET removed = removed + 1, d1_writes = d1_writes + excluded.d1_writes`
      ).bind(period, REMOVE_REPORT_WRITES)
    ]);
    const marker = await env.REPORTS.prepare("SELECT 1 FROM report_opt_outs WHERE run_id = ? AND expires_at >= ?")
      .bind(runId, expiresAt).first();
    if (!marker) return false;
    // A writer that already reserved this run must discard any stale object
    // before we can confirm removal. The marker still protects future writes
    // if storage takes too long and we have to return an unconfirmed result.
    const archived = env.REPORTS.prepare(
      "SELECT 1 FROM report_archive_attempt WHERE ? IN (SELECT value FROM json_each(run_ids))"
    ).bind(runId);
    for (let attempt = 0; attempt < 9; attempt++) {
      if (!await archived.first()) return true;
      if (attempt < 8) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  } catch (_) {
    return false;
  }
}
