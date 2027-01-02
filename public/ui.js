import { $ } from "./dom.js";
import {
  buildBehaviorSummary,
  buildNetworkIdentitySummary,
  buildReasonEvidence,
  buildRequestConsistencyRows,
  buildWebRtcComparison,
  buildWorkerConsistencyRows,
  ipIntelShortfall
} from "./report-view-model.js";
import { buildCheckRows, buildVerdictExplanation, buildVerdictGroupLines, CHECK_GROUPS, reasonHeadline, SEVERITY_LABEL } from "./checks-view-model.js";
import { computeBehavior, interactionCompleted } from "./runtime.js";
import { bool, escapeHtml, formatValue } from "./utils.js";
import { renderSurfacePanels } from "./surface-ui.js";
import { verdictVoice, verdictWord } from "./voice.js";

// One variant per group. The three groups stack, so each differs from the one above and below it.
const CHECK_GROUP_VARIANT = { automation: "card-field", behavior: "card-stamp", fingerprint: "card-plain" };
const CHECK_FILTER_LABELS = { all: "All", pass: "Pass", warn: "Warning", fail: "Fail", na: "Not available" };

let activeCheckFilter = "all";
let latestChecksReport = null;
let checkFiltersBound = false;

export function renderReport(state, report, options = {}) {
  const verdict = report.verdict || {};
  renderVoice(verdictVoice(verdict.classification, verdict.reasons || []));

  renderVerdictCard(report);
  renderReasons(verdict.reasons || [], report);
  renderChecks(report);
  renderServerSummary(report.server || {});
  renderBrowserSummary(state, report.client || {});
  renderSurfacePanels(report, renderKv);
  renderNetworkIdentity(report);
  renderWebRtcComparison(report);
  renderWorkerConsistency(report);
  renderBehaviorSummary(report);
  renderRuntime(state);

  if (!options.preserveJson) {
    $("#jsonOut").textContent = JSON.stringify(report, null, 2);
  }
}

// Each signal leads with its plain headline and its weight. The raw reason id, the server's message
// and the evidence are in the details, like the checks list.
function renderReasons(reasons, report) {
  const el = $("#reasons");
  if (!reasons.length) {
    el.innerHTML = `<div class="muted">All quiet. No tells in this report.</div>`;
    return;
  }
  el.innerHTML = reasons.slice(0, 12).map((reason) => `
    <div class="reason">
      <p class="reason-head">
        <strong class="reason-title">${escapeHtml(reasonHeadline(reason.id))}</strong>
        <span class="reason-weight">${escapeHtml(SEVERITY_LABEL[reason.severity] || reason.severity)} &middot; -${escapeHtml(String(reason.points))}</span>
      </p>
      <details class="reason-more">
        <summary>Details</summary>
        <p class="reason-id"><code>${escapeHtml(reason.id)}</code></p>
        <p class="reason-message">${escapeHtml(reason.message)}</p>
        ${renderReasonEvidence(reason, report)}
      </details>
    </div>
  `).join("");
}

function renderReasonEvidence(reason, report) {
  const evidence = buildReasonEvidence(reason, report);
  if (!evidence.length) return "";
  return `
    <dl class="reason-evidence">
      ${evidence.map((item) => `
        <div class="${item.tone === "alert" ? "is-alert" : ""}">
          <dt>${escapeHtml(item.label)}</dt>
          <dd>${escapeHtml(formatValue(item.value))}</dd>
        </div>
      `).join("")}
    </dl>
  `;
}

// The checks list: one group per heading, each row a disclosure. The label is the check name and
// its plain summary; opening it shows the raw observed value, the finding and the check's page.
function renderChecks(report, { announce = false } = {}) {
  bindCheckFilters();
  const el = $("#checksGroups");
  if (!report) {
    latestChecksReport = null;
    updateCheckFilterControls(countChecksByStatus([]), false);
    el.innerHTML = `<p class="muted">Waiting for the inspection.</p>`;
    return;
  }

  latestChecksReport = report;
  const rows = buildCheckRows(report);
  const counts = countChecksByStatus(rows);
  updateCheckFilterControls(counts, true);

  if (!rows.length) {
    el.innerHTML = `<p class="muted">No checks in this report.</p>`;
    return;
  }

  const filtered = activeCheckFilter === "all"
    ? rows
    : rows.filter((row) => row.status === activeCheckFilter);

  const emptyBanner = filtered.length === 0
    ? `
      <div class="check-empty-state" role="status">
        <p class="muted">No checks match the <strong>${escapeHtml(CHECK_FILTER_LABELS[activeCheckFilter])}</strong> filter.</p>
        <button type="button" class="button-secondary check-filter-reset" data-filter-reset>Show all checks</button>
      </div>
    `
    : "";

  const groupsHtml = CHECK_GROUPS.map(({ key, label }) => {
    const groupAll = rows.filter((row) => row.group === key);
    if (!groupAll.length) return "";
    const items = filtered.filter((row) => row.group === key);
    const body = items.length
      ? `<ul class="check-list">${items.map(renderCheckItem).join("")}</ul>`
      : `<p class="check-group-empty muted">No ${escapeHtml(CHECK_FILTER_LABELS[activeCheckFilter].toLowerCase())} checks in this group.</p>`;
    return `
      <section class="check-group card ${CHECK_GROUP_VARIANT[key]}" id="checks-${key}" aria-labelledby="checks-${key}-title">
        <h3 id="checks-${key}-title">${escapeHtml(label)}</h3>
        ${body}
      </section>
    `;
  }).join("");

  el.innerHTML = `${emptyBanner}${groupsHtml}`;

  if (announce || activeCheckFilter !== "all") {
    announceFilterStatus(filtered.length, rows.length);
  }
}

function bindCheckFilters() {
  if (checkFiltersBound) return;
  const container = $("#checksFilters");
  const groups = $("#checksGroups");
  if (!container || !groups) return;
  checkFiltersBound = true;

  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-status-filter]");
    if (!button || button.disabled || !latestChecksReport) return;
    const nextFilter = button.dataset.statusFilter;
    if (!Object.hasOwn(CHECK_FILTER_LABELS, nextFilter) || nextFilter === activeCheckFilter) return;
    activeCheckFilter = nextFilter;
    renderChecks(latestChecksReport, { announce: true });
  });

  groups.addEventListener("click", (event) => {
    const reset = event.target.closest("[data-filter-reset]");
    if (!reset || !latestChecksReport) return;
    activeCheckFilter = "all";
    renderChecks(latestChecksReport, { announce: true });
    $("#checksFilters")?.querySelector('[data-status-filter="all"]')?.focus();
  });
}

function countChecksByStatus(rows) {
  const counts = { all: rows.length, pass: 0, warn: 0, fail: 0, na: 0 };
  for (const row of rows) {
    if (Object.hasOwn(counts, row.status)) counts[row.status] += 1;
  }
  return counts;
}

function updateCheckFilterControls(counts, enabled) {
  const container = $("#checksFilters");
  if (!container) return;
  for (const button of container.querySelectorAll("[data-status-filter]")) {
    const status = button.dataset.statusFilter;
    button.disabled = !enabled;
    button.setAttribute("aria-pressed", String(status === activeCheckFilter));
    const countEl = button.querySelector("[data-filter-count]");
    if (countEl) countEl.textContent = String(counts[status] ?? 0);
  }
}

function announceFilterStatus(visibleCount, totalCount) {
  const statusEl = $("#checksFilterStatus");
  if (!statusEl) return;
  const label = CHECK_FILTER_LABELS[activeCheckFilter].toLowerCase();
  if (activeCheckFilter === "all") {
    statusEl.textContent = `Showing all ${totalCount} checks.`;
  } else if (visibleCount === 0) {
    statusEl.textContent = `No ${label} checks out of ${totalCount}.`;
  } else {
    statusEl.textContent = `Showing ${visibleCount} ${label} ${visibleCount === 1 ? "check" : "checks"} out of ${totalCount}.`;
  }
}

function renderCheckItem(row) {
  const status = escapeHtml(row.status);
  const observed = row.result && row.result !== row.summary ? `<p class="check-detail-line"><span class="check-detail-label">Observed</span> <code>${escapeHtml(row.result)}</code></p>` : "";
  const finding = row.finding ? `<p class="check-detail-line">${escapeHtml(row.finding)}</p>` : "";
  const about = row.slug ? `<a class="check-about" href="/checks/${escapeHtml(row.slug)}/">What this check means</a>` : "";
  // The row itself carries no status styling: the icon and the word next to the name say it.
  return `
    <li class="check-item">
      <details>
        <summary>
          <span class="check-icon check-${status}" aria-hidden="true">${escapeHtml(row.symbol)}</span>
          <span class="check-text">
            <span class="check-head">
              <span class="check-name">${escapeHtml(row.name)}</span>
              <span class="check-state check-${status}">${escapeHtml(row.label)}</span>
            </span>
            <span class="check-summary">${escapeHtml(row.summary)}</span>
          </span>
        </summary>
        <div class="check-detail">${observed}${finding}${about}</div>
      </details>
    </li>
  `;
}

function renderServerSummary(server) {
  const ipIntel = server.ipIntel?.normalized || {};
  const cfBot = server.cloudflareBotManagement || {};
  const summary = {
    IP: server.ip || "n/a",
    Country: server.cf?.country || ipIntel.country || "n/a",
    Colo: server.cf?.colo || "n/a",
    ASN: server.cf?.asn || ipIntel.asn || "n/a",
    Organization: server.cf?.asOrganization || ipIntel.providerName || "n/a",
    "HTTP protocol": server.cf?.httpProtocol || "n/a",
    "TCP RTT": server.cf?.clientTcpRtt != null ? `${server.cf.clientTcpRtt} ms` : "n/a",
    "Proxy/VPN/Tor/DC": `proxy=${bool(ipIntel.isProxy)} vpn=${bool(ipIntel.isVpn)} tor=${bool(ipIntel.isTor)} dc=${bool(ipIntel.isDatacenter)}`,
  };

  if (server.ipIntel?.enabled) {
    summary["IP reputation"] = `${server.ipIntel.provider || "active"} ${server.ipIntel.elapsedMs ? `(${server.ipIntel.elapsedMs} ms)` : ""}${ipIntelShortfall(server.ipIntel)}`;
  }

  if (cfBot.available) {
    summary["Managed bot score"] = `${cfBot.score} verified=${bool(cfBot.verifiedBot)}`;
    summary["JA3/JA4"] = `${cfBot.ja3Hash || "n/a"} / ${cfBot.ja4 || "n/a"}`;
  }

  renderKv("#serverSummary", summary);
}

function renderBrowserSummary(state, client) {
  const b = client.browser || {};
  const fp = client.fingerprints || {};
  const workers = client.workers || {};
  const webrtc = client.network?.webrtc || {};
  renderKv("#browserSummary", {
    "User-Agent": b.userAgent || "n/a",
    Platform: b.platform || "n/a",
    Timezone: b.timezone || "n/a",
    WebDriver: bool(b.webdriver),
    Plugins: Array.isArray(b.plugins) ? b.plugins.length : "n/a",
    "Canvas hash": fp.canvas?.hash || "n/a",
    "WebGL renderer": fp.webgl?.params?.unmaskedRenderer || fp.webgl?.params?.renderer || "n/a",
    "Audio hash": fp.audio?.hash || "n/a",
    "Worker platform": workers.webWorker?.platform || "n/a",
    "Service worker platform": workers.serviceWorker?.platform || "n/a",
    "WebRTC public IPs": (webrtc.publicIps || []).join(", ") || "none",
    "WebRTC private/mDNS": `${(webrtc.privateIps || []).join(", ") || "none"} / ${(webrtc.mdnsHosts || []).length || 0} mDNS`,
    "Behavior score": client.behavior?.score ?? "n/a",
    "Interaction test": challengeStatus(state)
  });
}

function renderNetworkIdentity(report) {
  renderKv("#networkIdentity", buildNetworkIdentitySummary(report));
}

function renderWebRtcComparison(report) {
  renderKv("#webrtcComparison", buildWebRtcComparison(report));
}

function renderBehaviorSummary(report) {
  renderKv("#behaviorSummary", buildBehaviorSummary(report));
}

function renderWorkerConsistency(report) {
  const requestTbody = $("#requestConsistencyTable tbody");
  requestTbody.innerHTML = buildRequestConsistencyRows(report).map((row) => `
    <tr>
      <td>${escapeHtml(row.label)}</td>
      <td><code>${escapeHtml(row.values.Request)}</code></td>
      <td><code>${escapeHtml(row.values.Browser)}</code></td>
      <td><span class="status-pill status-${escapeHtml(row.status)}">${escapeHtml(row.status)}</span></td>
    </tr>
  `).join("");

  const tbody = $("#workerConsistencyTable tbody");
  tbody.innerHTML = buildWorkerConsistencyRows(report).map((row) => `
    <tr>
      <td>${escapeHtml(row.label)}</td>
      <td><code>${escapeHtml(row.values.Window)}</code></td>
      <td><code>${escapeHtml(row.values["Web Worker"])}</code></td>
      <td><code>${escapeHtml(row.values.Iframe)}</code></td>
      <td><code>${escapeHtml(row.values["Service Worker"])}</code></td>
      <td><span class="status-pill status-${escapeHtml(row.status)}">${escapeHtml(row.status)}</span></td>
    </tr>
  `).join("");
}

export function renderRuntime(state) {
  const behavior = computeBehavior(state);
  renderKv("#runtime", {
    "Elapsed": `${Math.round(performance.now() - state.startedAt)} ms`,
    "Behavior score": behavior.score,
    "Events": Object.entries(behavior.summary.eventCounts).map(([key, value]) => `${key}:${value}`).join(" ") || "none",
    "Pointer distance": behavior.summary.pointerDistance,
    "Interaction test": challengeStatus(state)
  });
}

function challengeStatus(state) {
  return interactionCompleted(state) ? "complete" : state.interaction.startMs !== null ? "in progress" : "not started";
}

// The one verdict readout: the word, the score out of 100 on a bot-to-human scale, and one line per
// check group. The lines link to their group in the checks list. Called with no report while a run
// is collecting, which resets the card to its pending state.
const EMPTY_VERDICT_NOTE = {
  pending: "Waiting for the inspection.",
  failed: "The inspection could not be scored. Run it again."
};

// With no report the card shows emptyState: "pending" while a run is in flight, "failed" once it has ended unscored.
export function renderVerdictCard(report = null, emptyState = "pending") {
  const card = $("#verdictCard");
  if (!card) return;
  const verdict = report?.verdict || {};
  const score = report && Number.isFinite(verdict.score) ? verdict.score : null;
  $("#verdictWord").textContent = report ? verdictWord(verdict.classification, verdict.reasons) : verdictWord(emptyState);
  $("#verdictWord").dataset.risk = report && verdict.risk ? verdict.risk : emptyState;
  $("#verdictScore").textContent = score == null ? "–" : String(score);
  // The server's one-line verdict. An older report, or a run with no verdict, has none and the line stays hidden.
  const line = $("#verdictLine");
  line.textContent = report && typeof verdict.one_line === "string" ? verdict.one_line : "";
  line.hidden = !line.textContent;
  const marker = $("#verdictMarker");
  marker.hidden = score == null;
  marker.style.left = `${score ?? 0}%`;
  $("#verdictGroups").innerHTML = report
    ? renderVerdictLines(buildVerdictGroupLines(buildCheckRows(report)))
    : `<p class="muted">${escapeHtml(EMPTY_VERDICT_NOTE[emptyState])}</p>`;
  renderVerdictExplanation(report && score != null ? verdict : null);
}

function renderVerdictExplanation(verdict) {
  const details = $("#verdictExplain");
  const body = $("#verdictExplainBody");
  if (!details || !body) return;
  const explanation = buildVerdictExplanation(verdict);
  if (!explanation) {
    details.hidden = true;
    details.open = false;
    body.innerHTML = "";
    return;
  }

  const parts = [];
  if (explanation.math) {
    const { math } = explanation;
    const capRows = math.capAdjustments.map((cap) => `
      <div>
        <dt>${escapeHtml(cap.category)} cap (${escapeHtml(String(cap.cap))} max)</dt>
        <dd>+${escapeHtml(String(cap.saved))}</dd>
      </div>
    `).join("");
    const clampRow = math.clampedToZero
      ? `<div><dt>Minimum floor</dt><dd>Clamped to 0</dd></div>`
      : "";
    parts.push(`
      <dl class="verdict-math">
        <div><dt>Starting score</dt><dd>${escapeHtml(String(math.base))}</dd></div>
        <div><dt>Scored findings (${escapeHtml(String(math.scoredCount))})</dt><dd>${math.rawDeductions > 0 ? `−${escapeHtml(String(math.rawDeductions))}` : "0"}</dd></div>
        ${capRows}
        ${clampRow}
        <div class="verdict-math-total"><dt>Final score</dt><dd>${escapeHtml(String(math.finalScore))} / 100</dd></div>
      </dl>
    `);
    if (math.infoCount > 0) {
      parts.push(`<p class="verdict-explain-note muted">${escapeHtml(String(math.infoCount))} informational ${math.infoCount === 1 ? "finding" : "findings"} (0 points) did not affect the score.</p>`);
    }
  }

  if (explanation.ruleText) {
    parts.push(`<p class="verdict-explain-line">${escapeHtml(explanation.ruleText)}</p>`);
  }

  if (explanation.coverage) {
    const cov = explanation.coverage;
    const level = cov.level ? ` (${escapeHtml(cov.level)})` : "";
    const missing = cov.unchecked.length ? `. Not run: ${escapeHtml(cov.unchecked.join(", "))}` : "";
    parts.push(`<p class="verdict-explain-line">Evidence coverage: ${escapeHtml(String(cov.ran))} of ${escapeHtml(String(cov.total))} evidence checks ran${level}${missing}.</p>`);
  }

  parts.push(`<p class="verdict-explain-link"><a href="/methodology/">How Tells scores</a></p>`);
  body.innerHTML = parts.join("");
  details.hidden = false;
}

function renderVerdictLines(lines) {
  return `<ul class="verdict-lines">${lines.map((line) => `
    <li>
      <a class="verdict-line verdict-${escapeHtml(line.status)}" href="#${escapeHtml(line.anchor)}">
        <span class="check-icon check-${escapeHtml(line.status)}" role="img" aria-label="${escapeHtml(line.statusLabel)}">${escapeHtml(line.symbol)}</span>
        <span class="verdict-line-text"><span class="verdict-line-group">${escapeHtml(line.label)}</span>: <span class="verdict-line-sentence">${escapeHtml(line.sentence)}</span></span>
      </a>
    </li>
  `).join("")}</ul>`;
}

function renderKv(selector, obj) {
  const el = $(selector);
  el.innerHTML = Object.entries(obj).map(([key, value]) => `
    <div>${escapeHtml(key)}</div><div><code>${escapeHtml(formatValue(value))}</code></div>
  `).join("");
}

export function setStatus(text) {
  $("#status").textContent = text;
}

export function renderVoice(voice, detail = "") {
  const title = $("#verdictTitle");
  const figure = $("#verdictFigure");
  if (title) title.textContent = voice.title;
  if (figure) {
    figure.src = voice.figure.src;
    figure.alt = voice.figure.alt;
  }
  setStatus(detail ? `${voice.line} ${detail}` : voice.line);
}
