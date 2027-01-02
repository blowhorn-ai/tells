// Shareable results. A visitor who presses "Share this report" gets a private link to a redacted copy of that
// result that stops resolving after SHARE_DAYS. Nothing is stored until that action.
//
// The stored copy is built from an allow list, never by deleting fields from the full report: the verdict, the
// score, each check row's status and the id of the worst reason that fired, and the schema and catalog versions.
// Every readable sentence on the page comes from a fixed table at render time, so no measured value (IP
// address, WebRTC candidate, history length, extension probe, fingerprint hash, GPU vendor or renderer, font
// list) has a path from the report to the stored row or the page.

import catalog from "../schemas/check-catalog.json" with { type: "json" };
import { CHECKS, CHECK_STATUS, buildCheckRows, concernSummary } from "../public/checks-view-model.js";
import { PROVEN_BOT_WORD, verdictWord } from "../public/voice.js";
import { proofReason } from "../public/verdict-proof.js";
import { currentMode } from "./report-catalog.js";

export const SHARE_DAYS = 30;
// Bounds the table (cap x SHARE_DAYS rows) so sharing cannot outgrow the D1 free allowance. Counted in ledger.shares.
export const MAX_SHARES_PER_DAY = 200;
// Each share is one insert, one ledger upsert and, at expiry, one delete.
const WRITES_PER_SHARE = 3;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

export const ROBOTS = "noindex, nofollow, noarchive, nosnippet";

function short(value, max) {
  return typeof value === "string" ? value.slice(0, max) : null;
}

export function validShareId(value) {
  return typeof value === "string" && ID_PATTERN.test(value);
}

// 128 random bits, base64url: unguessable, and not derived from anything in the report.
export function newShareId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function redactForShare(report, now = new Date()) {
  const verdict = report?.verdict || {};
  const reasons = Array.isArray(verdict.reasons) ? verdict.reasons : [];
  const rows = buildCheckRows(report);
  // A row that cannot exist on this zone (no Bot Management) is not in the record, so a shared page never lists it.
  const checks = CHECKS.filter((check) => rows.some((row) => row.name === check.name)).map((check) => {
    const worst = reasons
      .filter((reason) => check.reasons.includes(reason?.id))
      .sort((a, b) => (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0))[0];
    const status = rows.find((row) => row.name === check.name)?.status;
    return {
      name: check.name,
      status: Object.hasOwn(CHECK_STATUS, status) ? status : "na",
      reason: worst ? short(worst.id, 64) : null
    };
  });
  return {
    schema_version: Number.isInteger(report?.schema_version) ? report.schema_version : null,
    catalog_version: catalog.catalog_version,
    scored_at: now.toISOString(),
    score: Number.isFinite(verdict.score) ? verdict.score : null,
    classification: short(verdict.classification, 32),
    // Whether the run held proof, so the copy says the same as the result page. Never which agent it was.
    proven: verdict.classification === "likely_bot" && proofReason(reasons) !== null,
    risk: short(verdict.risk, 16),
    checks,
    // Fixed names only: no claim and no id reaches a shared copy.
    agents: (report?.agent?.observed || []).filter((row) => row.driving).map((row) => short(row.name, 32))
  };
}

// Returns { id, expires_at } or { refused: "unavailable" | "busy" }.
export async function createShare(env, report, now = new Date()) {
  if (!env?.REPORTS) return { refused: "unavailable" };
  try {
    const mode = await currentMode(env, now);
    if (mode === "off" || mode === "count") return { refused: "unavailable" };
    const today = await env.REPORTS.prepare("SELECT shares FROM ledger WHERE period = ?")
      .bind(now.toISOString().slice(0, 10)).first();
    if ((today?.shares || 0) >= MAX_SHARES_PER_DAY) return { refused: "busy" };
    const id = newShareId();
    const expires = new Date(now.getTime() + SHARE_DAYS * 24 * 60 * 60 * 1000).toISOString();
    await env.REPORTS.batch([
      env.REPORTS.prepare("INSERT INTO shared_reports (id, created_at, expires_at, body) VALUES (?, ?, ?, ?)")
        .bind(id, now.toISOString(), expires, JSON.stringify(redactForShare(report, now))),
      env.REPORTS.prepare(
        `INSERT INTO ledger (period, d1_writes, shares) VALUES (?, ?, 1)
         ON CONFLICT(period) DO UPDATE SET d1_writes = d1_writes + excluded.d1_writes, shares = shares + 1`
      ).bind(now.toISOString().slice(0, 10), WRITES_PER_SHARE)
    ]);
    return { id, expires_at: expires };
  } catch (_) {
    return { refused: "unavailable" };
  }
}

// An expired link resolves to nothing, exactly like an unknown one, and its row is deleted on the spot.
export async function readShare(env, id, now = new Date()) {
  if (!env?.REPORTS || !validShareId(id)) return null;
  try {
    const row = await env.REPORTS.prepare("SELECT expires_at, body FROM shared_reports WHERE id = ?").bind(id).first();
    if (!row) return null;
    if (row.expires_at <= now.toISOString()) {
      await env.REPORTS.prepare("DELETE FROM shared_reports WHERE id = ?").bind(id).run();
      return null;
    }
    return { ...JSON.parse(row.body), expires_at: row.expires_at };
  } catch (_) {
    return null;
  }
}

export async function pruneShares(env, now = new Date()) {
  if (!env?.REPORTS) return false;
  try {
    await env.REPORTS.prepare("DELETE FROM shared_reports WHERE expires_at <= ?").bind(now.toISOString()).run();
    return true;
  } catch (_) {
    return false;
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function day(iso) {
  return String(iso).slice(0, 10);
}

function clock(iso) {
  return String(iso).slice(11, 16);
}

// The sentence under a check row comes from a fixed table, chosen by the row's status and worst reason id.
function rowSummary(check, entry) {
  // A check's pass line is a function when it reads the report for the sentence. It is never called here: only
  // a fixed string may reach the page.
  if (entry.status === "pass") return typeof check?.pass === "string" ? check.pass : "Nothing unusual found";
  if (entry.status === "na") return "Not available in this run";
  return concernSummary(entry.name, entry.reason);
}

export const SHARE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Robots-Tag": ROBOTS,
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'self' https://blowhorn.ai; img-src 'self'; font-src 'self' https://blowhorn.ai; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

function shell(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="${ROBOTS}">
  <meta name="referrer" content="no-referrer">
  <title>${escapeHtml(title)} | Blowhorn Tells</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="https://blowhorn.ai/assets/brand/cards.css">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="ambient-grid" aria-hidden="true"></div>
  <header class="site-header">
    <div class="wrap header-bar">
      <a class="brand" href="https://blowhorn.ai/" aria-label="Blowhorn home">
        <img class="logo-dark" src="/assets/brand/blowhorn-lockup-horizontal-on-dark.svg" alt="Blowhorn" width="176" height="44">
        <img class="logo-light" src="/assets/brand/blowhorn-lockup-horizontal.svg" alt="" width="176" height="44">
      </a>
      <a class="product-name" href="/" aria-label="Tells, the bot detection test">Tells</a>
    </div>
  </header>
  <main class="wrap share-page">
${body}
  </main>
</body>
</html>
`;
}

export function renderSharePage(record) {
  const byName = new Map(CHECKS.map((check) => [check.name, check]));
  const rows = (record.checks || []).map((entry) => {
    const status = CHECK_STATUS[entry.status] || CHECK_STATUS.na;
    const key = Object.hasOwn(CHECK_STATUS, entry.status) ? entry.status : "na";
    return `      <li class="share-row share-${key}"><span class="share-status" aria-label="${escapeHtml(status.label)}">${escapeHtml(status.symbol)}</span><div><strong>${escapeHtml(entry.name)}</strong><span class="muted">${escapeHtml(rowSummary(byName.get(entry.name), entry))}</span></div></li>`;
  }).join("\n");
  const score = Number.isFinite(record.score) ? `${record.score} out of 100. Higher is more human.` : "No score.";
  return shell("A shared Tells result", `    <section class="panel card card-paper share-summary">
      <p class="muted">A shared Tells result</p>
      <h1>${escapeHtml(record.proven === true ? PROVEN_BOT_WORD : verdictWord(record.classification))}</h1>
      <p>${escapeHtml(score)}</p>
${record.agents?.length ? `      <p>Agent identified: <strong>${escapeHtml(record.agents.join(" and "))}</strong></p>\n` : ""}    </section>
    <section class="panel card card-paper">
      <h2>Checks performed</h2>
      <ul class="share-rows">
${rows}
      </ul>
    </section>
    <section class="panel card card-plain share-note">
      <p>The score belongs to report schema ${escapeHtml(record.schema_version ?? "unknown")} and check catalog ${escapeHtml(record.catalog_version || "unknown")}. It was scored on <time datetime="${escapeHtml(record.scored_at)}">${escapeHtml(day(record.scored_at))}</time> and this link stops working on <time datetime="${escapeHtml(record.expires_at)}">${escapeHtml(day(record.expires_at))} at ${escapeHtml(clock(record.expires_at))} UTC</time>.</p>
      <p>It shows only what the person who ran the check chose to share: the verdict, the score, each check's result and, if a browser agent was seen driving the page, its name. It leaves out the IP address, WebRTC addresses, fingerprint values, graphics card, fonts, browsing history length and extension results.</p>
    </section>`);
}

export function renderUnavailablePage() {
  return shell("Link not available", `    <section class="panel card card-paper share-summary share-unavailable">
      <h1>This result is not available</h1>
      <p>The link may have expired, or it may never have existed. Shared results are kept for ${SHARE_DAYS} days.</p>
    </section>`);
}
