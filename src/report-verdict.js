import { assessBehaviorEvidence } from "../public/behavior-score.js";
import { agentNames, classifyAgentMarkers, describeAgentMarkers } from "../public/agent-markers.js";
import { prototypeLieMismatches } from "../public/collect-tells.js";
import { classifyPointerTells } from "../public/pointer-tells.js";
import { classifyStability } from "../public/fingerprint-stability.js";
import { validateFingerprintStability } from "../public/generated/validate-fingerprint-stability.js";
import { validateInteractionReport } from "../public/generated/validate-interaction-report.js";
import { classifyInfobarBand } from "../public/infobar-band.js";
import { classifyTakeoverOverlay } from "../public/takeover-overlay.js";
import { evaluateInteractionChecks, INTERACTION_CALIBRATED, INTERACTION_CHECK_IDS } from "../public/interaction-checks.js";
import { doNotTrackState, thirdPartyCookieStatus } from "../public/tracker-blocking.js";
import { getSuspiciousProxyHeaders } from "./proxy-headers.js";
import { HEADER_REASON_IDS } from "./server-signals.js";
import { DNS_RESOLVER_STATUSES } from "../public/dns-resolver-status.js";
import { sameTimezone } from "./timezone.js";
import { reasonHeadline } from "../public/checks-view-model.js";
import {
  collectClientHintHighEntropyMismatches,
  collectLocaleRegions,
  collectUserAgentDataHighEntropyMismatches,
  ipCountryCode,
  languageListsOverlap,
  normalizeBrowserLanguages,
  normalizePlatformLabel,
  parseClientHintBoolean,
  parseAcceptLanguage,
  parseClientHintToken
} from "./header-consistency.js";

// The interaction checks are provisional and stay warn-only until 20+ completed human runs
// have set their thresholds (the flag and the calibration record live with the thresholds
// in public/interaction-checks.js). While the flag is false a raw fail adds a medium reason
// and a raw warn adds a low one, and the most the checks can ever take off the score is 37,
// so they cannot make a verdict bot on their own. Setting it to true scores a raw fail high
// and a raw warn medium; scripts/calibrate.mjs only endorses that once its guard passes.
export { INTERACTION_CALIBRATED };

// Every reason id scoreReport can emit. Scoring an id that is not listed throws, so a new reason has to be
// registered here, and the page needs a plain phrase for each one (REASON_PLAIN in public/checks-view-model.js).
export const REASON_IDS = Object.freeze([
  "server_missing_ua",
  ...HEADER_REASON_IDS,
  "proxy_headers",
  "datacenter_asn_heuristic",
  "ip_tor",
  "ip_proxy",
  "ip_vpn",
  "ip_datacenter",
  "ip_abuser",
  "ip_blacklisted",
  "ip_crawler",
  "ipqs_high_fraud_score",
  "managed_bot_score_low",
  "managed_bot_score_borderline",
  "cloudflare_verified_bot",
  "navigator_webdriver",
  "client_headless_user_agent",
  "automation_globals",
  "cdp_serialization_signal",
  "webdriver_own_property",
  "webdriver_getter_patched",
  "native_function_patched",
  "prototype_lie_mismatch",
  "document_automation_keys",
  "synthetic_input",
  "input_while_hidden",
  "input_without_focus",
  "notification_permission_contradiction",
  "zero_size_window",
  "infobar_band",
  "infobar_appeared",
  "takeover_overlay",
  "agent_page_markers",
  "pointer_twist",
  "pointer_zero_pressure",
  "honeypot_triggered",
  "ua_platform_mismatch",
  "worker_platform_mismatch",
  "iframe_platform_mismatch",
  "timezone_mismatch",
  "locale_country_mismatch",
  "screen_viewport_impossible",
  "request_client_ua_mismatch",
  "accept_language_mismatch",
  "client_hint_platform_mismatch",
  "client_hint_mobile_mismatch",
  "client_hint_high_entropy_mismatch",
  "ua_data_high_entropy_mismatch",
  "mobile_touch_mismatch",
  "mac_arm_intel_gpu",
  "notification_permission_default_state",
  "empty_plugins_chromium",
  "prototype_getter_not_native",
  "plugin_reference_mismatch",
  "plugin_item_overflow",
  "webgl_missing",
  "canvas_error",
  "fingerprint_context_inconsistent",
  "fingerprint_randomized",
  "third_party_cookies_blocked",
  "do_not_track_on",
  "webrtc_public_ip_mismatch",
  "dns_resolver_country_mismatch",
  "browser_edge_latency_gap",
  "performance_memory_anomaly",
  "behavior_score_low",
  "behavior_score_borderline",
  "behavior_no_input",
  "behavior_evidence_invalid",
  "interaction_report_invalid",
  ...INTERACTION_CHECK_IDS
]);
const REGISTERED_REASONS = new Set(REASON_IDS);

export const INTERACTION_RULES = INTERACTION_CALIBRATED
  ? { fail: { severity: "high", points: 25 }, warn: { severity: "medium", points: 12 } }
  : { fail: { severity: "medium", points: 3 }, warn: { severity: "low", points: 1 } };
// The calibrated rule set, exported for calibration tooling: the before/after counts in
// scripts/calibrate.mjs score a candidate threshold set with these points, whatever the
// flag says today. Production scoring always uses INTERACTION_RULES above.
export const INTERACTION_RULES_CALIBRATED = { fail: { severity: "high", points: 25 }, warn: { severity: "medium", points: 12 } };

export function enrichClientConsistency(client, server) {
  if (!client || typeof client !== "object") return client;

  const consistency = { ...(client.consistency || {}) };
  const requestUserAgent = server?.userAgent || null;
  const browserUserAgent = client.browser?.userAgent || null;
  if (requestUserAgent && browserUserAgent && requestUserAgent !== browserUserAgent) {
    consistency.userAgentMismatch = { requestUserAgent, browserUserAgent };
  }

  const requestLanguages = parseAcceptLanguage(server?.headers?.["accept-language"]);
  const browserLanguages = normalizeBrowserLanguages(client.browser?.languages);
  if (requestLanguages.length && browserLanguages.length && !languageListsOverlap(requestLanguages, browserLanguages)) {
    consistency.acceptLanguageMismatch = {
      requestLanguages,
      browserLanguages
    };
  }

  const requestUaPlatform = parseClientHintToken(server?.headers?.["sec-ch-ua-platform"]);
  const browserUaPlatform = client.browser?.userAgentData?.platform || null;
  if (requestUaPlatform && browserUaPlatform && normalizePlatformLabel(requestUaPlatform) !== normalizePlatformLabel(browserUaPlatform)) {
    consistency.clientHintPlatformMismatch = {
      requestPlatform: requestUaPlatform,
      browserPlatform: browserUaPlatform
    };
  }

  const requestUaMobile = parseClientHintBoolean(server?.headers?.["sec-ch-ua-mobile"]);
  const browserUaMobile = client.browser?.userAgentData?.mobile;
  if (requestUaMobile != null && typeof browserUaMobile === "boolean" && requestUaMobile !== browserUaMobile) {
    consistency.clientHintMobileMismatch = {
      requestMobile: requestUaMobile,
      browserMobile: browserUaMobile
    };
  }

  const clientHintHighEntropyMismatches = collectClientHintHighEntropyMismatches(
    server?.headers,
    client.browser?.userAgentData?.highEntropy
  );
  if (clientHintHighEntropyMismatches.length) {
    consistency.clientHintHighEntropyMismatch = {
      mismatches: clientHintHighEntropyMismatches
    };
  }

  const uaDataHighEntropyMismatch = collectUserAgentDataHighEntropyMismatches({
    Window: client.browser,
    "Web Worker": client.workers?.webWorker,
    Iframe: client.workers?.iframe,
    "Service Worker": client.workers?.serviceWorker
  });
  if (uaDataHighEntropyMismatch) {
    consistency.userAgentDataHighEntropyMismatch = uaDataHighEntropyMismatch;
  }

  const uaLooksMobile = /android|iphone|ipad|ipod|mobile/i.test(browserUserAgent || requestUserAgent || "");
  const touchPoints = Number(client.browser?.maxTouchPoints);
  const touchEventPresent = client.browser?.features?.touchEvent;
  if (uaLooksMobile && Number.isFinite(touchPoints) && touchPoints === 0 && touchEventPresent === false) {
    consistency.mobileTouchMismatch = {
      userAgent: browserUserAgent || requestUserAgent,
      maxTouchPoints: touchPoints,
      touchEvent: touchEventPresent
    };
  }

  const browserTimezone = client.browser?.timezone || null;
  const ipTimezone = server?.ipIntel?.normalized?.timezone || server?.cf?.timezone || null;
  if (browserTimezone && ipTimezone && !sameTimezone(browserTimezone, ipTimezone)) {
    consistency.timezoneMismatch = { browserTimezone, ipTimezone };
  }

  // Language region against IP country. Server-derived, so a client-sent value is replaced.
  // The check is skipped when the IP country is unknown or no language tag names a country,
  // and any one matching region passes: a multilingual setup that includes the IP country
  // agrees, whatever else it also lists. Travel and expats mismatch legitimately, which is
  // why the reason scores low (see scoreReport).
  delete consistency.localeCountryMismatch;
  const ipCountry = ipCountryCode(server);
  const localeTag = typeof client.browser?.locale === "string" ? client.browser.locale : client.browser?.locale?.locale;
  const localeRegions = collectLocaleRegions([
    ...browserLanguages,
    ...requestLanguages,
    client.browser?.language,
    localeTag
  ]);
  if (ipCountry && localeRegions.length && !localeRegions.includes(ipCountry)) {
    consistency.localeCountryMismatch = { ipCountry, localeRegions, browserLanguages, requestLanguages };
  }

  const serverIp = server?.ip || null;
  const webrtc = client.network?.webrtc;
  if (serverIp && webrtc?.publicIps?.length) {
    if (!client.network) client.network = {};
    const hasServerIp = webrtc.publicIps.includes(serverIp);
    const different = webrtc.publicIps.filter((ip) => ip !== serverIp);
    client.network.webrtc = {
      ...webrtc,
      serverIp,
      publicIpMatchedServer: hasServerIp,
      additionalPublicIps: hasServerIp ? different : [],
      differentPublicIps: hasServerIp ? [] : different,
      publicIpLeakDifferentFromServer: !hasServerIp && different.length > 0
    };
  }

  return { ...client, consistency };
}

// Reasons that are certain automation markers, not suggestions. Each one alone means likely_bot.
export const DECISIVE_REASON_IDS = new Set([
  "navigator_webdriver",
  "client_headless_user_agent",
  "automation_globals",
  "document_automation_keys",
  "webdriver_own_property",
  "webdriver_getter_patched",
  "synthetic_input",
  "agent_page_markers",
  "pointer_twist",
  "pointer_zero_pressure",
  "honeypot_triggered"
]);

// Several reasons measure the same underlying fact, so their points stack. Each group below can
// take at most its cap off the score, so one cause cannot dominate and the rest of the score
// keeps spreading. Decisive markers are not capped; they decide the class by themselves.
export const CATEGORY_CAPS = Object.freeze({
  network: {
    cap: 45,
    ids: ["datacenter_asn_heuristic", "ip_tor", "ip_proxy", "ip_vpn", "ip_datacenter", "ip_abuser", "ip_blacklisted", "ip_crawler", "ipqs_high_fraud_score", "managed_bot_score_low", "managed_bot_score_borderline", "cloudflare_verified_bot"]
  },
  platform: {
    cap: 40,
    ids: ["ua_platform_mismatch", "worker_platform_mismatch", "iframe_platform_mismatch", "request_client_ua_mismatch", "client_hint_platform_mismatch", "client_hint_mobile_mismatch", "client_hint_high_entropy_mismatch", "ua_data_high_entropy_mismatch", "mobile_touch_mismatch", "mac_arm_intel_gpu"]
  },
  headers: {
    cap: 40,
    ids: ["server_missing_ua", "proxy_headers", ...HEADER_REASON_IDS]
  }
});

// How much of the evidence a verdict actually rests on. A check that could not run is not a pass,
// so it is listed here instead of being counted as clean.
export function assessCoverage(report, behavior, interaction) {
  const server = report.server || {};
  const client = report.client || {};
  const checks = {
    ip_intelligence: Boolean(server.ipIntel?.normalized),
    // A check that can never run on this zone is not part of the count, so it is neither checked nor
    // listed as not run. It joins only when Cloudflare Bot Management supplies the field.
    ...(server.cloudflareBotManagement?.available === true ? { managed_bot_score: true } : {}),
    webrtc: Array.isArray(client.network?.webrtc?.publicIps),
    dns_resolver: DNS_RESOLVER_STATUSES.includes(client.consistency?.dnsResolver?.status),
    behavior: Boolean(client.behavior) && behavior != null && !isNoInputRun(behavior.summary),
    interaction_challenge: interaction?.task?.completed === true
  };
  const checked = Object.keys(checks).filter((id) => checks[id]);
  const unchecked = Object.keys(checks).filter((id) => !checks[id]);
  // Behavior and the interaction challenge are the evidence a person produces; without either,
  // a clean verdict is a statement about headers and fingerprints only.
  // The thresholds predate the DNS reading, so a report that lacks it keeps the level it had.
  const level = checked.length >= 4 ? "high" : checked.length >= 2 ? "medium" : "low";
  return { level, checked, unchecked };
}

export function scoreReport(
  report,
  interaction = deriveInteraction(report.client?.interaction),
  behavior = deriveBehavior(report.client?.behavior, interaction?.task?.completed === true),
  stability = deriveFingerprintStability(report.client?.fingerprints?.stability),
  // Calibration tooling only (scripts/calibrate.mjs): score a candidate interaction
  // rule set for before/after counts. Production callers omit it.
  interactionRules = INTERACTION_RULES
) {
  const reasons = [];
  let score = 100;

  const server = report.server || {};
  const client = report.client || {};
  const browser = client.browser || {};
  const fingerprints = client.fingerprints || {};
  const automation = client.automation || {};
  const consistency = client.consistency || {};
  const network = client.network || {};
  const surfaces = client.surfaces || {};
  const userAgent = browser.userAgent || "";
  const isMobileBrowser = /android|iphone|ipad|ipod|mobile/i.test(userAgent);

  const penalize = (points, id, severity, message, data = undefined) => {
    if (!REGISTERED_REASONS.has(id)) throw new Error(`Reason id ${id} is not in REASON_IDS.`);
    score -= points;
    reasons.push({ id, severity, points, message, data });
  };

  if (!server.userAgent) penalize(25, "server_missing_ua", "high", "Server saw no User-Agent header.");
  for (const reason of server.headerSignals?.reasons || []) {
    const points = reason.severity === "high" ? 25 : reason.severity === "medium" ? 12 : 5;
    penalize(points, reason.id, reason.severity, reason.message);
  }

  const suspiciousProxyHeaders = getSuspiciousProxyHeaders(server.proxyHeaders);
  if (Object.keys(suspiciousProxyHeaders).length) {
    penalize(20, "proxy_headers", "medium", "Request includes explicit proxy forwarding headers beyond Cloudflare's normal Worker forwarding context.", suspiciousProxyHeaders);
  }

  if (server.datacenterHeuristic?.isLikelyDatacenter) {
    penalize(15, "datacenter_asn_heuristic", "medium", "Cloudflare ASN organization resembles hosting/datacenter provider.", server.datacenterHeuristic);
  }

  const ipIntel = server.ipIntel?.normalized;
  if (ipIntel) {
    if (ipIntel.isTor) penalize(45, "ip_tor", "high", "IP intelligence says IP is Tor exit traffic.", ipIntel);
    if (ipIntel.isProxy) penalize(35, "ip_proxy", "high", "IP intelligence says IP is proxy traffic.", ipIntel);
    if (ipIntel.isVpn) penalize(30, "ip_vpn", "high", "IP intelligence says IP is VPN traffic.", ipIntel);
    if (ipIntel.isDatacenter) penalize(18, "ip_datacenter", "medium", "IP intelligence says IP belongs to hosting/datacenter space.", ipIntel);
    if (ipIntel.isAbuser) penalize(15, "ip_abuser", "medium", "IP intelligence marks IP as abusive or high-risk.", ipIntel);
    if (ipIntel.isCrawler) penalize(35, "ip_crawler", "high", "IP intelligence says IP belongs to crawler traffic.", ipIntel);
    if (typeof ipIntel.fraudScore === "number" && ipIntel.fraudScore >= 85) {
      penalize(20, "ipqs_high_fraud_score", "high", "IPQS fraud score is high.", ipIntel);
    }
  }

  // A spam-list hit is mail-abuse evidence about the address, not proof about this browser:
  // shared and reassigned addresses carry other people's listings. Low weight until the
  // hit rate on ordinary traffic is known. An unchecked lookup scores nothing.
  const ipBlacklist = server.ipBlacklist;
  if (ipBlacklist?.listed) {
    const hits = Array.isArray(ipBlacklist.hits) ? ipBlacklist.hits : [];
    penalize(8, "ip_blacklisted", "low", `IP address is listed on a spam blacklist (${hits.join(", ") || "spam list"}).`, { hits });
  }

  const cfBot = server.cloudflareBotManagement;
  if (cfBot?.available) {
    if (typeof cfBot.score === "number" && cfBot.score < 30 && !cfBot.verifiedBot) {
      penalize(30, "managed_bot_score_low", "high", "Managed bot score is below 30.", cfBot);
    } else if (typeof cfBot.score === "number" && cfBot.score < 50 && !cfBot.verifiedBot) {
      penalize(12, "managed_bot_score_borderline", "medium", "Managed bot score is below 50.", cfBot);
    }
    if (cfBot.verifiedBot === true) {
      penalize(35, "cloudflare_verified_bot", "high", "Cloudflare identifies this request as verified bot traffic.", cfBot);
    }
  }

  if (browser.webdriver === true) penalize(40, "navigator_webdriver", "high", "navigator.webdriver is true.");
  if (/headlesschrome|phantomjs|slimerjs/i.test(userAgent)) {
    penalize(40, "client_headless_user_agent", "high", "Client User-Agent contains headless marker.");
  }
  if (automation.present?.length) {
    penalize(30, "automation_globals", "high", "Known automation globals found on window.", automation.present);
  }
  if (automation.cdpSerializationSignal === true) {
    // Chrome 137 and later never fire this getter, so only a trip is evidence; a quiet probe proves nothing.
    penalize(20, "cdp_serialization_signal", "medium", "Chrome DevTools Protocol serialization signal tripped.");
  }
  scoreRemoteControlTells(client, { isMobileBrowser }, penalize);

  if (consistency.uaPlatformMismatch) {
    penalize(18, "ua_platform_mismatch", "medium", "User-Agent OS and navigator.platform do not align.", consistency.uaPlatformMismatch);
  }
  if (consistency.workerPlatformMismatch) {
    penalize(18, "worker_platform_mismatch", "medium", "Window navigator.platform differs from Web Worker navigator.platform.", consistency.workerPlatformMismatch);
  }
  if (consistency.iframePlatformMismatch) {
    penalize(12, "iframe_platform_mismatch", "medium", "Window navigator.platform differs from iframe navigator.platform.", consistency.iframePlatformMismatch);
  }
  if (consistency.timezoneMismatch) {
    penalize(14, "timezone_mismatch", "medium", "Browser timezone differs from IP geolocation timezone.", consistency.timezoneMismatch);
  }
  if (consistency.localeCountryMismatch) {
    penalize(5, "locale_country_mismatch", "low", "Browser language region does not match the IP country.", consistency.localeCountryMismatch);
  }
  if (consistency.screenViewportImpossible) {
    penalize(12, "screen_viewport_impossible", "medium", "Viewport dimensions exceed screen dimensions.", consistency.screenViewportImpossible);
  }
  if (consistency.userAgentMismatch) {
    penalize(22, "request_client_ua_mismatch", "high", "Request User-Agent differs from browser-reported User-Agent.", consistency.userAgentMismatch);
  }
  if (consistency.acceptLanguageMismatch) {
    penalize(12, "accept_language_mismatch", "medium", "Request Accept-Language does not align with browser languages.", consistency.acceptLanguageMismatch);
  }
  if (consistency.clientHintPlatformMismatch) {
    penalize(14, "client_hint_platform_mismatch", "medium", "Request UA-CH platform differs from browser-reported UA data platform.", consistency.clientHintPlatformMismatch);
  }
  if (consistency.clientHintMobileMismatch) {
    penalize(12, "client_hint_mobile_mismatch", "medium", "Request UA-CH mobile hint differs from browser-reported UA data mobile flag.", consistency.clientHintMobileMismatch);
  }
  if (consistency.clientHintHighEntropyMismatch) {
    penalize(14, "client_hint_high_entropy_mismatch", "medium", "Request high-entropy UA-CH hints differ from browser-reported UA data.", consistency.clientHintHighEntropyMismatch);
  }
  if (consistency.userAgentDataHighEntropyMismatch) {
    penalize(14, "ua_data_high_entropy_mismatch", "medium", "High-entropy UA data differs across browser execution contexts.", consistency.userAgentDataHighEntropyMismatch);
  }
  // Apple Silicon Macs have no Intel GPU. Intel Macs report x86, and Chrome under
  // Rosetta still reports arm with an Apple GPU, so neither matches.
  const uaData = browser.userAgentData;
  if (uaData?.platform === "macOS" && uaData.highEntropy?.architecture === "arm") {
    const webglRenderer = fingerprints.webgl?.params?.unmaskedRenderer || "";
    const webgpuVendor = fingerprints.webgpu?.adapterInfo?.vendor || "";
    if (/\bintel\b/i.test(webglRenderer) || /^intel$/i.test(webgpuVendor)) {
      penalize(0, "mac_arm_intel_gpu", "low", "Client hints report an ARM Mac but the GPU is reported as Intel.", { architecture: "arm", webglRenderer, webgpuVendor });
    }
  }
  if (consistency.mobileTouchMismatch) {
    penalize(12, "mobile_touch_mismatch", "medium", "Mobile User-Agent has no matching touch capability surface.", consistency.mobileTouchMismatch);
  }

  if (browser.permissions?.notifications?.state === "default" && browser.permissions?.notifications?.permission === "default") {
    penalize(8, "notification_permission_default_state", "low", "Notification permission state is 'default'; stealth tooling has historically produced this mismatch.");
  }
  // EdgiOS runs on WebKit. In desktop mode on iPad its User-Agent says Macintosh, so isMobileBrowser misses it.
  if (browser.plugins?.length === 0 && /chrome|chromium|edg(?!ios)/i.test(userAgent) && !isMobileBrowser) {
    penalize(10, "empty_plugins_chromium", "medium", "Chromium-like browser reports zero plugins.");
  }
  if (browser.prototypeChecks?.nativeGetterFailures?.length) {
    penalize(15, "prototype_getter_not_native", "medium", "Navigator property getter does not look native.", browser.prototypeChecks.nativeGetterFailures);
  }
  if (browser.pluginsConsistency?.referenceMismatch === true) {
    penalize(10, "plugin_reference_mismatch", "medium", "navigator.plugins nested enabledPlugin references are inconsistent.");
  }
  if (browser.pluginsConsistency?.itemOverflowMatchesFirst === false && browser.plugins?.length > 0) {
    penalize(5, "plugin_item_overflow", "low", "navigator.plugins.item overflow behavior differs from expected Chromium behavior.");
  }

  if (fingerprints.webgl?.supported === false) {
    penalize(10, "webgl_missing", "medium", "WebGL unavailable.");
  }
  const canvasError = fingerprints.canvas?.hashError || fingerprints.canvas?.error;
  if (canvasError) {
    penalize(8, "canvas_error", "low", "Canvas fingerprint failed or was blocked.", canvasError);
  }
  scoreFingerprintStability(stability, penalize);
  if (report.client) scoreTrackerBlocking(client, server, penalize);

  if (network.webrtc?.publicIpLeakDifferentFromServer === true) {
    penalize(25, "webrtc_public_ip_mismatch", "high", "WebRTC exposed a public IP different from the HTTP request IP.", network.webrtc);
  }
  // Warn-only: a resolver in another country is a finding to show, not yet a tell to score, until real human
  // runs have shown how often a clean browser trips it. Zero points keeps it out of the tell counts.
  if (consistency.dnsResolverMismatch) {
    penalize(0, "dns_resolver_country_mismatch", "low", "The DNS resolver that answered the browser is in a different country than the request IP.", consistency.dnsResolverMismatch);
  }
  if (network.ping?.medianMs != null && server.cf?.clientTcpRtt != null) {
    const browserPing = Number(network.ping.medianMs);
    const cfTcp = Number(server.cf.clientTcpRtt);
    if (Number.isFinite(browserPing) && Number.isFinite(cfTcp) && browserPing > cfTcp * 8 && browserPing > 300) {
      penalize(8, "browser_edge_latency_gap", "low", "Browser-to-edge fetch latency is much higher than Cloudflare TCP RTT.", { browserPing, cfTcp });
    }
  }
  const memoryAnomalies = analyzePerformanceMemorySamples(network.ping?.memorySamples || surfaces.performance?.samples || []);
  if (memoryAnomalies.length) {
    penalize(12, "performance_memory_anomaly", "medium", "performance.memory samples contain impossible heap values.", memoryAnomalies);
  }

  // A server-only check has no client report, so there is no behaviour evidence to require.
  // A report that omits the evidence, or whose evidence does not hold together, is its own finding:
  // the claimed score is ignored, and the absence is not a pass.
  if (report.client) {
    if (behavior == null) {
      penalize(25, "behavior_evidence_invalid", "high", "Behavior evidence was missing, malformed or inconsistent and was not scored.");
    } else if (isNoInputRun(behavior.summary)) {
      // A run with no input at all or only scroll events is inconclusive behaviour
      // evidence, reported on its own and costing no points. Low and borderline bands
      // apply only when pointer, key, or touch input was observed (or under 3.5s).
      penalize(0, "behavior_no_input", "low", "No pointer or key input was observed during the run.", behavior.summary);
    } else if (behavior.score < 0.25) {
      penalize(25, "behavior_score_low", "high", "Behavior score is very low.", behavior.summary);
    } else if (behavior.score < 0.5) {
      penalize(12, "behavior_score_borderline", "medium", "Behavior score is borderline.", behavior.summary);
    }
  }

  scoreInteraction(interaction, penalize, new Set(reasons.map((reason) => reason.id)), interactionRules);

  const categoryCaps = [];
  for (const [category, { cap, ids }] of Object.entries(CATEGORY_CAPS)) {
    const members = new Set(ids);
    const raw = reasons.filter((reason) => members.has(reason.id)).reduce((sum, reason) => sum + reason.points, 0);
    if (raw > cap) {
      score += raw - cap;
      categoryCaps.push({ category, raw_points: raw, cap });
    }
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  let classification = score >= 75 ? "likely_human" : score >= 45 ? "suspicious" : "likely_bot";
  let classificationRule = "score";
  // Certain automation markers decide the class on their own: a page that reports
  // navigator.webdriver or a headless UA is automated, whatever else scored well.
  const decisive = reasons.find((reason) => DECISIVE_REASON_IDS.has(reason.id));
  if (decisive) {
    classification = "likely_bot";
    classificationRule = `decisive:${decisive.id}`;
  } else if (classification === "likely_human" && reasons.some((reason) => reason.severity === "high")) {
    // Any other high severity finding caps the verdict at suspicious. The rule is
    // named in the output so a score of 75 or more with this class is explained.
    classification = "suspicious";
    classificationRule = "high_severity_cap";
  }
  const risk = classification === "likely_human" ? "low" : classification === "suspicious" ? "medium" : "high";

  const coverage = assessCoverage(report, behavior, interaction);
  return { score, classification, classification_rule: classificationRule, risk, one_line: verdictLine({ score, classification, coverage, reasons }), coverage, reasons, ...(categoryCaps.length ? { category_caps: categoryCaps } : {}) };
}

const LINE_WORD = { likely_human: "Looks human", suspicious: "Hard to tell", likely_bot: "Looks like a bot" };
const COVERAGE_NAME = {
  ip_intelligence: "IP reputation",
  managed_bot_score: "Cloudflare bot score",
  webrtc: "WebRTC",
  dns_resolver: "DNS resolver",
  behavior: "pointer and key input",
  interaction_challenge: "interaction challenge"
};
const SEVERITY_ORDER = { high: 3, medium: 2, low: 1 };
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

// A sentence short enough to quote. It states the verdict word and score, how many of the evidence checks ran,
// the checks that did not (never read as clean) and the findings that fired, and it names nothing the report
// does not hold. "No signals flagged" is only said when every evidence check ran.
export function verdictLine({ score, classification, coverage, reasons }) {
  const word = LINE_WORD[classification] || "Not scored";
  const ran = coverage.checked.length;
  const total = ran + coverage.unchecked.length;
  const missing = coverage.unchecked.map((id) => COVERAGE_NAME[id] || id);
  const top = [...reasons].sort((a, b) => (SEVERITY_ORDER[b.severity] || 0) - (SEVERITY_ORDER[a.severity] || 0) || b.points - a.points)[0];
  const found = reasons.length
    ? `${plural(reasons.length, "signal")} flagged, led by "${reasonHeadline(top.id)}"`
    : missing.length
      ? "no signals flagged by the checks that ran"
      : "no signals flagged";
  const evidence = `${ran} of ${plural(total, "evidence check")} ran${missing.length ? ` (not run: ${missing.join(", ")})` : ""}`;
  return `${word}: ${score}/100, ${found}; ${evidence}.`;
}

// A run long enough to have shown input with zero input events observed, or a
// reading-only session with scroll events and no pointermove, pointerdown, click,
// keydown, or touch input. Under 3.5s a still or brief scroll run simply had no time yet.
function isNoInputRun(summary) {
  if (!(summary?.elapsedMs > 3500)) return false;
  const counts = summary.eventCounts || {};
  if (Object.keys(counts).length === 0) return true;
  return (summary.touchEvents || 0) === 0
    && (counts.scroll || 0) > 0
    && !(counts.pointermove || 0)
    && !(counts.pointerdown || 0)
    && !(counts.click || 0)
    && !(counts.keydown || 0);
}

// The client's score is ignored. The summary and the posted event tail are scored with the same
// formula the page uses. Returns null when that evidence is missing, malformed or inconsistent,
// and otherwise the behaviour object with the server score. A claimed score that disagrees is
// kept on claimedScore and is not an input to the verdict.
export function deriveBehavior(behavior, interactionCompleted = false) {
  const assessed = assessBehaviorEvidence(behavior, interactionCompleted);
  if (!assessed.ok) return null;
  const { score: claimed, claimedScore: _claimed, ...rest } = behavior;
  const derived = { ...rest, score: assessed.score };
  if (typeof claimed === "number" && Number.isFinite(claimed) && claimed !== assessed.score) derived.claimedScore = claimed;
  return derived;
}

// The client's own checks array is ignored: every status is re-derived from the numbers, so the
// client cannot choose its results. A report that does not match the schema is dropped.
// Validates the client's interaction report and re-derives its checks from the numbers. Computed once per
// POST and shared by scoring and the response. Returns undefined when there is no report, null when it does
// not match the schema, and otherwise the report with server-derived checks.
export function deriveInteraction(interaction) {
  if (interaction === undefined || interaction === null) return undefined;
  if (!validateInteractionReport(interaction)) return null;
  return { ...interaction, checks: evaluateInteractionChecks(interaction) };
}

// Takes the result of deriveInteraction, so the report is not validated or evaluated a second time.
// scoredIds holds the reason ids already scored for this report. int_trusted counts the same script-made events
// as synthetic_input (scoreRemoteControlTells), so when that has scored, int_trusted keeps its status but adds nothing.
export function scoreInteraction(interaction, penalize, scoredIds = new Set(), rules = INTERACTION_RULES) {
  if (interaction === undefined) return;
  if (interaction === null) {
    penalize(5, "interaction_report_invalid", "low", "Interaction report did not match its schema and was not scored.");
    return;
  }
  if (interaction.task.completed !== true) return;
  for (const check of interaction.checks) {
    const rule = rules[check.status];
    if (!rule) continue;
    if (check.id === "int_trusted" && scoredIds.has("synthetic_input")) continue;
    penalize(rule.points, check.id, rule.severity, `Interaction test: ${check.observed}.`, { status: check.status, provisional: check.provisional ?? !INTERACTION_CALIBRATED });
  }
}

// Replaces client.behavior with the server-derived score. Evidence that cannot be scored is
// removed, so the response does not echo a number the verdict refused. interactionCompleted
// is the validated interaction report's task.completed; when omitted, it is read from the client.
export function withDerivedBehavior(client, interactionCompleted) {
  if (!client || client.behavior == null) return client;
  const completed = typeof interactionCompleted === "boolean"
    ? interactionCompleted
    : deriveInteraction(client.interaction)?.task?.completed === true;
  const behavior = deriveBehavior(client.behavior, completed);
  if (behavior == null) {
    const { behavior: _invalid, ...rest } = client;
    return rest;
  }
  return { ...client, behavior };
}

// The client copy that goes back in the response: an interaction report that failed validation is removed,
// and a valid one carries the server-derived checks, so the response never echoes the client's statuses.
export function withValidInteraction(client, interaction = deriveInteraction(client?.interaction)) {
  if (!client || client.interaction === undefined || client.interaction === null) return client;
  if (interaction === null) {
    const { interaction: _invalid, ...rest } = client;
    return rest;
  }
  return { ...client, interaction };
}

// Re-derives each class so the client cannot pick its own. Returns undefined when there is no
// report, and null when it fails the schema or a count is impossible.
export function deriveFingerprintStability(stability) {
  if (stability === undefined || stability === null) return undefined;
  if (!validateFingerprintStability(stability)) return null;
  const derived = {};
  for (const [surface, entry] of Object.entries(stability)) {
    if (entry.distinct > entry.reads) return null;
    derived[surface] = { ...entry, classification: classifyStability(entry) };
  }
  return derived;
}

// A context mismatch looks like a main-thread-only spoof. Randomization scores 0 because privacy
// browsers and anti-detect browsers both randomize.
export function scoreFingerprintStability(stability, penalize) {
  if (!stability) return;
  const surfacesWith = (classes) => Object.keys(stability).filter((surface) => classes.includes(stability[surface].classification));
  const inconsistent = surfacesWith(["context_inconsistent"]);
  if (inconsistent.length) {
    penalize(15, "fingerprint_context_inconsistent", "medium", "A fingerprint surface reads one value on the main thread and another in a worker or iframe.", inconsistent);
  }
  const randomized = surfacesWith(["randomized_session", "randomized_per_read"]);
  if (randomized.length) {
    penalize(0, "fingerprint_randomized", "low", "A fingerprint surface is randomized, as privacy browsers do.", randomized);
  }
}

// The response echoes the server-derived classes and drops a report that failed validation.
export function withDerivedFingerprintStability(client, stability = deriveFingerprintStability(client?.fingerprints?.stability)) {
  if (!client?.fingerprints || client.fingerprints.stability === undefined) return client;
  const { stability: _sent, ...fingerprints } = client.fingerprints;
  return { ...client, fingerprints: stability ? { ...fingerprints, stability } : fingerprints };
}

// Both reasons are info: 0 points, and they never change the Tracker blocking row.
export function scoreTrackerBlocking(client, server, penalize) {
  if (thirdPartyCookieStatus(client?.trackerBlocking) === "blocked") {
    penalize(0, "third_party_cookies_blocked", "low", "A frame from another site could not keep a cookie, so third-party cookies are blocked.", client.trackerBlocking.thirdPartyCookies);
  }
  const dnt = doNotTrackState(client?.browser?.doNotTrack, server?.headers?.dnt);
  if (dnt.on) penalize(0, "do_not_track_on", "low", "Do Not Track is on.", { page: dnt.page, header: dnt.header });
}

export function scoreRemoteControlTells(client, { isMobileBrowser = false } = {}, penalize) {
  const browser = client?.browser || {};
  const tells = client?.tells || {};
  const input = tells.input || {};

  if (tells.webdriver?.definedOn === "navigator") {
    penalize(25, "webdriver_own_property", "high", "navigator.webdriver is redefined on the navigator object itself, where stealth patches hide it.", tells.webdriver);
  } else if (tells.webdriver?.getterNative === false) {
    penalize(25, "webdriver_getter_patched", "high", "The navigator.webdriver getter is not native code.", tells.webdriver);
  }
  const nativeFunctions = tells.nativeFunctions || {};
  if (nativeFunctions.functionToString === false || nativeFunctions.permissionsQuery === false) {
    penalize(15, "native_function_patched", "medium", "Function.prototype.toString or permissions.query has been replaced by script.", nativeFunctions);
  }
  const prototypeLies = prototypeLieMismatches(tells.prototypeLies);
  if (prototypeLies.length) {
    penalize(15, "prototype_lie_mismatch", "medium", "Function.prototype.toString or a navigator getter disagrees across the page, an iframe, a worker, and a service worker.", prototypeLies);
  }
  if (tells.documentAutomationKeys?.length) {
    penalize(30, "document_automation_keys", "high", "Automation driver keys found on document.", tells.documentAutomationKeys);
  }
  if (input.untrusted > 0) {
    penalize(30, "synthetic_input", "high", "Input events were generated by script (isTrusted is false).", input);
  }
  if (input.trustedWhileHidden > 0) {
    penalize(25, "input_while_hidden", "high", "Trusted input arrived while the page was hidden. A person cannot click or type into a hidden tab.", input);
  } else if (input.trustedWithoutFocus > 0) {
    penalize(12, "input_without_focus", "medium", "Trusted input arrived while the page did not have focus.", input);
  }

  const notifications = browser.permissions?.notifications;
  if (notifications?.state === "prompt" && notifications?.permission === "denied") {
    penalize(12, "notification_permission_contradiction", "medium", "Notification.permission says denied while permissions.query says prompt. A normal browser never reports both.", notifications);
  }

  const screen = browser.screen || {};
  if (!isMobileBrowser && screen.innerWidth > 0 && (screen.outerWidth === 0 || screen.outerHeight === 0)) {
    penalize(25, "zero_size_window", "high", "The window reports a zero outer size, which no visible browser window has.", {
      outerWidth: screen.outerWidth,
      outerHeight: screen.outerHeight,
      innerWidth: screen.innerWidth,
      innerHeight: screen.innerHeight
    });
  }
  if (!isMobileBrowser) scoreInfobarBand(client, penalize);
  scoreTakeoverOverlay(client, penalize);
  scoreAgentControl(client, penalize);
}

// Readings of a browser under an agent's control, each decisive. The page cannot see a debugger
// attach itself, only what the controller does: the elements its extension adds to the page, a twist the
// extension stamps on its pointer events, and a press with no pressure that raw CDP input produces.
export function scoreAgentControl(client, penalize) {
  const tells = client?.tells || {};
  const markers = classifyAgentMarkers(tells.agentMarkers);
  if (markers) {
    penalize(35, "agent_page_markers", "high", `A browser agent's own page elements were found: ${agentNames(markers)} (${describeAgentMarkers(markers)}). Its extension adds them while it works in a tab.`, markers);
  }
  if (Number.isInteger(tells.honeypot) && tells.honeypot > 0) {
    penalize(35, "honeypot_triggered", "high", "Software clicked a button that is off screen, out of the tab order and hidden from screen readers, so no person can reach it.", { clicks: Math.min(tells.honeypot, 50) });
  }
  const pointer = classifyPointerTells(tells.pointer, client?.browser?.userAgent);
  if (pointer?.twist) {
    penalize(35, "pointer_twist", "high", "Trusted mouse events carried a nonzero twist, which a mouse never reports and a browser agent's extension stamps on the pointer events it sends.", pointer);
  }
  if (pointer?.zeroPressureDown) {
    penalize(35, "pointer_zero_pressure", "high", "A trusted mouse press reported zero pressure. A real mouse or trackpad in Chromium reports 0.5, and input sent over the DevTools protocol without a force value reports 0.", pointer);
  }
}

// A foreign full-viewport overlay that blocks the hit test at the viewport center, as a
// remote-control extension's take-control layer does. 12 points, medium: strong on its own,
// never decisive, and a consumer extension's small icons and menus never reach the shape.
// The side-panel width gap that can accompany it is display-only (surfaces.sideChrome) and
// scores nothing here, so docked DevTools is not called a bot.
export function scoreTakeoverOverlay(client, penalize) {
  const finding = classifyTakeoverOverlay(client?.surfaces?.takeoverOverlay);
  if (!finding) return;
  penalize(12, "takeover_overlay", "medium", "A foreign overlay covers the viewport and blocks the page's own controls at the center, as a remote-control take-control layer does.", finding);
}

// Both reasons are info for now: 0 points, low, so the row warns while the false-alarm rate is unknown.
export function scoreInfobarBand(client, penalize) {
  const browser = client?.browser || {};
  const uaData = browser.userAgentData || {};
  const result = classifyInfobarBand({
    samples: client?.surfaces?.windowGeometry?.samples,
    brands: uaData.brands,
    platform: uaData.platform,
    mobile: uaData.mobile
  });
  if (result.band) {
    penalize(0, "infobar_band", "low", "The page is one Chrome infobar shorter than the window. An unsupported command-line flag, the automation bar, the debugger bar or another Chrome infobar is showing.", { ...result.band, changes: result.changes });
  }
  const appeared = result.changes.filter((change) => change.change === "appeared");
  if (appeared.length) {
    penalize(0, "infobar_appeared", "low", "A Chrome infobar appeared while the page was open and the window kept its size, as the debugger bar does when an extension attaches.", result.changes);
  }
}

function analyzePerformanceMemorySamples(samples) {
  if (!Array.isArray(samples)) return [];
  const anomalies = [];
  for (const sample of samples) {
    if (!sample || sample.supported === false) continue;
    const used = Number(sample.usedJSHeapSize);
    const total = Number(sample.totalJSHeapSize);
    const limit = Number(sample.jsHeapSizeLimit);
    const ratio = Number(sample.usedRatio);
    const data = { t: sample.t ?? null, usedJSHeapSize: used, totalJSHeapSize: total, jsHeapSizeLimit: limit, usedRatio: ratio };

    if (![used, total, limit].every((value) => Number.isFinite(value) && value > 0)) {
      anomalies.push({ id: "memory_non_positive_or_missing", ...data });
    } else {
      if (used > total) anomalies.push({ id: "heap_used_exceeds_total", ...data });
      if (total > limit) anomalies.push({ id: "heap_total_exceeds_limit", ...data });
      if (limit < 128 * 1024 * 1024) anomalies.push({ id: "heap_limit_too_small", ...data });
    }
    if (Number.isFinite(ratio) && (ratio < 0 || ratio > 1.05)) {
      anomalies.push({ id: "heap_ratio_out_of_range", ...data });
    }
  }
  return anomalies.slice(0, 8);
}

export function detectionMatrix(server, client) {
  const cfBot = server?.cloudflareBotManagement;
  const rows = [
    { name: "Request profile", status: "checked", notes: "Headers, client IP, location, ASN, protocol, and timing signals." },
    { name: "Proxy indicators", status: "checked", notes: "Forwarding headers and network identity patterns." },
    { name: "Datacenter pattern", status: "checked", notes: "Hosting and provider signals in the connection profile." }
  ];

  if (server?.ipIntel?.normalized) {
    rows.push({ name: "VPN / proxy / Tor intelligence", status: "checked", notes: "External reputation and privacy-network signals, including spam-list hits." });
  }

  if (cfBot?.available) {
    rows.push(
      { name: "Managed bot score", status: "checked", notes: "Managed reputation and verified bot signals." },
      { name: "TLS fingerprint", status: "checked", notes: "Connection fingerprint signals included in the report." }
    );
  }

  if (client) {
    rows.push(
      { name: "Browser data", status: "checked", notes: "Navigator, screen, storage, media, permissions, and client hints." },
      { name: "Browser fingerprint", status: "checked", notes: "Canvas, WebGL, audio, fonts, and graphics capability hashes." },
      { name: "Fingerprint surfaces", status: "checked", notes: "Performance memory, resource timing, EME, speech voices, feature policy, sensor surfaces, a capped extension discovery probe, and the display-only side-chrome width gap. Extension discovery is display-only, and a miss is inconclusive." },
      { name: "Tracker blocking", status: "checked", notes: "Whether a frame from another site can keep a cookie, and the Do Not Track setting. Reported, never scored." },
      { name: "Performance memory pings", status: "checked", notes: "Heap used, heap total, and heap limit are sent with latency pings and checked for impossible values." },
      { name: "Worker consistency", status: "checked", notes: "Cross-context browser consistency checks." },
      { name: "WebRTC network clues", status: "checked", notes: "Candidate and address consistency signals." },
      { name: "Latency", status: "checked", notes: "Browser-to-edge timing signals." },
      { name: "Remote-control tells", status: "checked", notes: "Patched webdriver getters, replaced native functions, driver keys on document, script-generated or hidden-page input, zero-size windows, permission contradictions, Chrome infobars, and foreign full-viewport overlays, a browser agent's page traces, and mouse presses with a twist or zero pressure that only a controller sends." },
      { name: "Behavioural classification", status: "checked", notes: "Pointer, key, scroll, focus, and timing activity." },
      { name: "Interaction", status: "checked", notes: "Start, type-in and Submit: click order and geometry, press length, key rhythm and dwell, focus and blur, tab visibility, and whether the value arrived as typed keys." }
    );
  }

  return rows;
}
