import { collectAutomationSignals, collectBrowser } from "./collect-browser.js";
import { collectFingerprints } from "./collect-fingerprints.js";
import { collectFingerprintStability } from "./collect-stability.js";
import { buildInteractionReport, INTERACTION_PHRASE } from "./collect-interaction.js";
import { collectNetwork } from "./collect-network.js";
import { collectSurfaceIndicators } from "./collect-surfaces.js";
import { collectTells, probePrototypeLies } from "./collect-tells.js";
import { collectTrackerBlocking } from "./collect-tracker-blocking.js";
import { collectWorkers } from "./collect-workers.js";
import { $ } from "./dom.js";
import { renderCrowd } from "./crowd.js";
import { clearShare } from "./share.js";
import { COLLECT_HEADER, RUN_HEADER, currentRunId, isCollectionOn, newRunId } from "./collection.js";
import { computeBehavior } from "./runtime.js";
import { renderReport, renderVerdictCard, renderVoice, setStatus } from "./ui.js";
import { failureVoice, verdictVoice } from "./voice.js";
import { guessPlatformOs, guessUaOs, simplifyPerformanceEntry } from "./utils.js";

const SCORING_TIMEOUT_MS = 15_000;
let latestRun = 0;

// Resolves true when the server returned a verdict, false when the run failed, and null when a newer run
// started before this one finished. Only the newest run touches the page, so an older, slower run cannot
// overwrite its verdict or re-enable the Run button while it is still running.
// An automatic re-run keeps the run id: it is the same visit read again, so it is stored and counted once.
export async function runChecks(state, { sameRun = false } = {}) {
  const run = ++latestRun;
  if (!sameRun) newRunId();
  const isLatest = () => run === latestRun;
  const runBtn = $("#runBtn");
  // Disabling the button drops its focus. Remember it, and whether the user clicks elsewhere meanwhile.
  const hadFocus = document.activeElement === runBtn;
  let clickedElsewhere = false;
  const onPointerDown = (event) => { if (event.target !== runBtn) clickedElsewhere = true; };
  document.addEventListener("pointerdown", onPointerDown, true);
  runBtn.disabled = true;
  renderVoice(verdictVoice("pending"), "Collecting signals in this browser.");
  renderVerdictCard(null);
  showInteractionStatus(state, "Interaction test complete. Checking the verdict now.");

  try {
    const browser = await collectBrowser();
    const automation = collectAutomationSignals();

    const [workers, fingerprints, stability, network, surfaces, trackerBlocking] = await Promise.all([
      collectWorkers(),
      collectFingerprints(),
      collectFingerprintStability().catch(() => null),
      collectNetwork(state),
      collectSurfaceIndicators(state),
      collectTrackerBlocking().catch(() => ({ thirdPartyCookies: { status: "failed" } }))
    ]);

    const client = {
      page: collectPageData(state),
      browser,
      automation,
      tells: attachPrototypeLies(collectTells(state), workers),
      workers,
      fingerprints: stability ? { ...fingerprints, stability } : fingerprints,
      surfaces,
      network,
      trackerBlocking,
      consistency: computeConsistency(browser, workers, network),
      behavior: computeBehavior(state),
      interaction: state.interaction.report || notTakenInteraction()
    };

    if (!isLatest()) return null;
    setStatus("Inspection in progress. Sending the readings to the server for scoring.");
    const report = await postReport(client);
    if (!isLatest()) return null;
    state.report = report;
    state.rawClient = client;
    clearShare();
    renderReport(state, report);
    renderCrowd(report);
    for (const id of ["#copyBtn", "#downloadBtn", "#shareBtn", "#copyRawBtn", "#downloadRawBtn"]) $(id).disabled = false;
    showInteractionStatus(state, "Interaction test complete. The verdict is shown above.");
    return true;
  } catch (error) {
    if (!isLatest()) return null;
    renderVoice(failureVoice(String(error && error.message ? error.message : error)));
    renderVerdictCard(state.report, "failed");
    $("#jsonOut").textContent = String(error && error.stack ? error.stack : error);
    showInteractionStatus(state, "The verdict could not be scored. Press Run the inspection to send the interaction test again.");
    return false;
  } finally {
    document.removeEventListener("pointerdown", onPointerDown, true);
    if (isLatest()) {
      runBtn.disabled = false;
      if (hadFocus && !clickedElsewhere && [runBtn, document.body].includes(document.activeElement)) {
        runBtn.focus({ preventScroll: true });
      }
    }
  }
}

// Every run, from Submit or from the Run button, carries the completed interaction test, so the
// test's status line follows the newest run's outcome rather than only the run Submit started.
function attachPrototypeLies(tells, workers) {
  const page = tells.prototypeLies?.page || probePrototypeLies(navigator);
  return {
    ...tells,
    prototypeLies: {
      page,
      iframe: workers?.iframe?.prototypeLies ?? null,
      worker: workers?.webWorker?.prototypeLies ?? null,
      serviceWorker: workers?.serviceWorker?.prototypeLies ?? null
    }
  };
}

function showInteractionStatus(state, text) {
  if (state.interaction.report) $("#challengeStatus").textContent = text;
}

// The interaction report is always sent. Before Submit it describes an untaken test, which scores nothing.
function notTakenInteraction() {
  return buildInteractionReport([], {
    phraseLength: INTERACTION_PHRASE.length,
    startMs: null,
    endMs: null,
    completed: false,
    valueMatches: false,
    valueSetterNative: null,
    fullscreen: false
  });
}

async function postReport(client) {
  const headers = { "Content-Type": "application/json", [RUN_HEADER]: currentRunId() };
  if (!isCollectionOn()) headers[COLLECT_HEADER] = "off";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SCORING_TIMEOUT_MS);
  try {
    const response = await fetch("/api/report", {
      method: "POST",
      headers,
      body: JSON.stringify(client),
      signal: controller.signal
    });
    // The deadline stays active until the entire report body has arrived.
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Scoring took too long.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function collectPageData(state) {
  const navigation = performance.getEntriesByType("navigation")[0];
  return {
    url: location.href,
    origin: location.origin,
    referrer: document.referrer || null,
    title: document.title,
    visibilityState: document.visibilityState,
    isSecureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    elapsedMs: Math.round(performance.now() - state.startedAt),
    navigation: navigation ? simplifyPerformanceEntry(navigation) : null
  };
}

export function computeConsistency(browser, workers, network) {
  const consistency = {};
  const uaOS = guessUaOs(browser.userAgent);
  const platformOS = guessPlatformOs(browser.platform);

  if (uaOS && platformOS && uaOS !== platformOS) {
    consistency.uaPlatformMismatch = { userAgentOS: uaOS, platformOS, platform: browser.platform };
  }
  if (workers.webWorker?.platform && browser.platform && workers.webWorker.platform !== browser.platform) {
    consistency.workerPlatformMismatch = { windowPlatform: browser.platform, workerPlatform: workers.webWorker.platform };
  }
  if (workers.iframe?.platform && browser.platform && workers.iframe.platform !== browser.platform) {
    consistency.iframePlatformMismatch = { windowPlatform: browser.platform, iframePlatform: workers.iframe.platform };
  }
  if (browser.screen?.innerWidth > browser.screen?.width + 8 || browser.screen?.innerHeight > browser.screen?.height + 8) {
    consistency.screenViewportImpossible = browser.screen;
  }
  if (network.webrtc?.publicIps?.length) {
    consistency.webrtcPublicIps = network.webrtc.publicIps;
  }
  return consistency;
}
