// Shared by the page's overlay probe and the Worker's scoring.
// A remote-control extension that holds the tab often injects a full-viewport
// "take control" overlay into the page. Content-script DOM is the page's DOM, so
// the host element is visible even when the UI inside it lives in a closed shadow
// root: it covers the viewport and it takes the hit test at the viewport center,
// so the page's own controls no longer hit-test.
//
// The check is judged against this page's own markup. The probe snapshots the
// elements present when the page boots (the baseline). A candidate is foreign
// when it is not in the baseline and does not sit inside a baseline element
// below <body>, which is where the page itself renders, or when its tree carries
// an extension-scheme URL. A consumer extension such as a password manager
// injects small icons and menus, not a full-viewport hit-test blocker, so its
// presence alone never scores: an extension URL is extra evidence on a candidate
// that already covers the viewport and blocks the center, never a finding alone.
//
// The side-panel half is display-only. A docked side panel shrinks the web
// contents, so outerWidth - innerWidth grows, but docked DevTools and page zoom
// do the same. Until the gap shape separates a side panel from DevTools, the gap
// is shown and never scored, so a DevTools-open session is not called a bot.
// The debugger infobar that chrome.debugger attach produces is the height-side
// companion and stays with infobar_band / infobar_appeared (see infobar-band.js);
// attach and detach cycles make that height flicker.

export const OVERLAY_MIN_COVERAGE = 0.9;
export const OVERLAY_RECORD_COVERAGE = 0.5;
export const OVERLAY_CANDIDATE_LIMIT = 8;
export const SIDE_CHROME_MIN_GAP_PX = 160;

const EXTENSION_URL = /(?:chrome|moz|safari-web)-extension:\/\//i;
const SCAN_ELEMENT_LIMIT = 3000;
const SUBTREE_SCAN_LIMIT = 200;

const round3 = (value) => Math.round(value * 1000) / 1000;

// Pure classification of posted evidence, re-run by the Worker so the client
// cannot pick its own result. Returns the first candidate that is a foreign,
// fixed, full-viewport hit-test blocker, or null.
export function classifyTakeoverOverlay(evidence) {
  const candidates = Array.isArray(evidence?.candidates) ? evidence.candidates : [];
  for (const candidate of candidates.slice(0, OVERLAY_CANDIDATE_LIMIT)) {
    if (!candidate || candidate.pageOwn !== false) continue;
    if (candidate.position !== "fixed") continue;
    if (candidate.hitTestBlocked !== true) continue;
    if (!Number.isFinite(candidate.coverageWidth) || !Number.isFinite(candidate.coverageHeight)) continue;
    if (candidate.coverageWidth < OVERLAY_MIN_COVERAGE || candidate.coverageHeight < OVERLAY_MIN_COVERAGE) continue;
    return {
      tag: typeof candidate.tag === "string" ? candidate.tag.slice(0, 32) : null,
      coverageWidth: round3(candidate.coverageWidth),
      coverageHeight: round3(candidate.coverageHeight),
      addedAfterLoad: candidate.addedAfterLoad === true,
      extensionUrl: candidate.extensionUrl === true,
      t: Number.isFinite(candidate.t) ? candidate.t : null
    };
  }
  return null;
}

// Display-only side-chrome width gap from the window geometry readings. A gap
// that is still there on the latest reading is reported with how it arrived:
// present from the first reading, or opened after a resize. It is never scored.
export function classifySideChrome(samples) {
  const list = (Array.isArray(samples) ? samples : []).filter(
    (sample) => sample && Number.isFinite(sample.outerWidth) && Number.isFinite(sample.innerWidth) &&
      sample.outerWidth > 0 && sample.innerWidth > 0
  );
  if (!list.length) return null;
  const gaps = list.map((sample) => sample.outerWidth - sample.innerWidth);
  const widthGap = gaps[gaps.length - 1];
  if (widthGap <= SIDE_CHROME_MIN_GAP_PX) return null;
  const samplesWithGap = gaps.filter((gap) => gap > SIDE_CHROME_MIN_GAP_PX).length;
  return {
    widthGap,
    maxWidthGap: Math.max(...gaps),
    threshold: SIDE_CHROME_MIN_GAP_PX,
    samplesWithGap,
    persistent: samplesWithGap >= 2,
    appearedAfterResize: gaps[0] <= SIDE_CHROME_MIN_GAP_PX,
    scored: false
  };
}

// The probe state the page keeps from boot: the baseline element set, the set of
// elements added after boot, and plain evidence for overlays seen while they were
// up, so one removed before the report is built is still on record.
export function createOverlayProbe(doc) {
  const baseline = new WeakSet();
  for (const element of doc.querySelectorAll("*")) baseline.add(element);
  return { baseline, added: new WeakSet(), observations: [], observer: null };
}

export function observeOverlayProbe(probe, doc, win, now) {
  if (!probe || typeof win.MutationObserver !== "function" || !doc.documentElement) return probe;
  const observer = new win.MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes || []) {
        if (node?.nodeType !== 1) continue;
        probe.added.add(node);
        // Only a new top-level host can be a takeover overlay. The page renders
        // inside its own containers, so additions there are not inspected.
        if (node.parentElement !== doc.body && node.parentElement !== doc.documentElement) continue;
        for (const element of [node, ...node.querySelectorAll("*")].slice(0, SUBTREE_SCAN_LIMIT)) {
          const candidate = inspectElement(element, doc, win, probe, now());
          if (candidate) pushObservation(probe, candidate);
        }
      }
    }
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  probe.observer = observer;
  return probe;
}

function pushObservation(probe, candidate) {
  if (probe.observations.length >= OVERLAY_CANDIDATE_LIMIT) return;
  const seen = probe.observations.some((item) =>
    item.tag === candidate.tag && item.coverageWidth === candidate.coverageWidth &&
    item.coverageHeight === candidate.coverageHeight && item.pageOwn === candidate.pageOwn);
  if (!seen) probe.observations.push(candidate);
}

// Evidence for the report: candidates still in the DOM now, plus the ones the
// observer saw earlier. Without a probe from boot there is no baseline to judge
// foreign against, so the scan reports no candidates rather than guessing.
export function collectTakeoverOverlay(probe, doc = document, win = window, t = null) {
  if (!probe?.baseline) return { scanned: false, candidates: [] };
  const candidates = [];
  const elements = doc.body ? [...doc.body.querySelectorAll("*")].slice(0, SCAN_ELEMENT_LIMIT) : [];
  for (const element of elements) {
    const candidate = inspectElement(element, doc, win, probe, t);
    if (candidate) candidates.push(candidate);
    if (candidates.length >= OVERLAY_CANDIDATE_LIMIT) break;
  }
  for (const observation of probe.observations) {
    if (candidates.length >= OVERLAY_CANDIDATE_LIMIT) break;
    candidates.push(observation);
  }
  return { scanned: true, candidates };
}

// One element as overlay evidence, or null when it is not near the shape: fixed,
// visible, pointer events on, and covering at least half the viewport each way.
// The page's own fixed backdrop is pointer-events: none, so it never qualifies.
function inspectElement(element, doc, win, probe, t) {
  const viewportWidth = win.innerWidth;
  const viewportHeight = win.innerHeight;
  if (!viewportWidth || !viewportHeight) return null;
  const rect = element.getBoundingClientRect();
  const coverageWidth = rect.width / viewportWidth;
  const coverageHeight = rect.height / viewportHeight;
  if (coverageWidth < OVERLAY_RECORD_COVERAGE || coverageHeight < OVERLAY_RECORD_COVERAGE) return null;
  const style = win.getComputedStyle(element);
  if (style.position !== "fixed") return null;
  if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") return null;
  if (Number.parseFloat(style.opacity) === 0) return null;

  const extensionUrl = hasExtensionUrl(element);
  const hit = doc.elementFromPoint(viewportWidth / 2, viewportHeight / 2);
  return {
    tag: String(element.tagName || "").toLowerCase().slice(0, 32),
    position: "fixed",
    coverageWidth: round3(coverageWidth),
    coverageHeight: round3(coverageHeight),
    hitTestBlocked: Boolean(hit) && (hit === element || element.contains(hit)),
    addedAfterLoad: wasAdded(element, probe),
    extensionUrl,
    pageOwn: !extensionUrl && isPageOwn(element, doc, probe),
    openShadowRoot: Boolean(element.shadowRoot),
    t: Number.isFinite(t) ? Math.round(t) : null
  };
}

function wasAdded(element, probe) {
  for (let node = element; node; node = node.parentElement) {
    if (probe.added.has(node)) return true;
  }
  return false;
}

// The page's own markup: present at boot, or rendered inside a boot element below
// <body>. A foreign host appended to <body> or <html> has no such ancestor.
function isPageOwn(element, doc, probe) {
  if (probe.baseline.has(element)) return true;
  for (let node = element.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    if (probe.baseline.has(node)) return true;
  }
  return false;
}

// Boolean only: the extension id in the URL is not collected.
function hasExtensionUrl(element) {
  const nodes = [element, ...element.querySelectorAll("*")].slice(0, SUBTREE_SCAN_LIMIT);
  for (const node of nodes) {
    for (const name of ["src", "href", "style"]) {
      const value = node.getAttribute?.(name);
      if (value && EXTENSION_URL.test(value)) return true;
    }
  }
  return false;
}
