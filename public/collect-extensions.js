// Browser extension discovery. The probe list is the generated catalog, a curated
// allow-list of public resources. Safari and Firefox are not probed by id. A miss,
// a timeout, or a probe that never started is inconclusive, not proof of absence.
// Nothing in this module changes the score.

import { buildExtensionInsights } from "./extension-insights.js";
import { EXTENSION_PROBE_CATALOG } from "./generated/extension-probes.js";

export const PARTIAL_PROBE_NOTE = "This is a partial probe of known public resources and visible side effects, not a complete inventory. Disabled extensions, dynamic resource URLs (use_dynamic_url), and Safari or Firefox extension ids cannot be seen this way. A resource that did not load is not proof that an extension is absent.";

export const CONTENT_BLOCKER_CLASS = "a content blocker appears to be active";

const SCHEMES = [
  ["chrome-extension://", "chrome-extension", "chromium extension scheme url"],
  ["moz-extension://", "moz-extension", "firefox extension scheme url"],
  ["safari-web-extension://", "safari-web-extension", "safari extension scheme url"],
  ["webkit-extension://", "webkit-extension", "webkit extension scheme url"]
];

export function detectBrowserFamily(userAgent = "", userAgentData = null) {
  const ua = String(userAgent || "");
  const brands = browserBrands(userAgentData);
  const brandHas = (pattern) => brands.some((brand) => pattern.test(brand));

  // Edge before Chrome: an Edge UA also contains Chrome/.
  if (/\bEdg(?:iOS|A)?\//.test(ua) || brandHas(/Microsoft Edge/i)) return "edge";
  if (/\b(?:Firefox|FxiOS)\//.test(ua) || brandHas(/^Firefox$/i)) return "firefox";
  if (
    /HeadlessChrome\//.test(ua) ||
    /\b(?:Chrome|Chromium|CriOS|OPR)\//.test(ua) ||
    brandHas(/Chromium|Google Chrome|Opera|Brave/i)
  ) {
    return "chromium";
  }
  // Safari/ without Chrome, Chromium, CriOS, Edg, FxiOS, or an Android WebView token.
  const androidWebView = /\bwv\b/.test(ua);
  if (/\bSafari\//.test(ua) && !/\b(?:Chrome|Chromium|CriOS|Edg|FxiOS)\//.test(ua) && !androidWebView) {
    return "safari";
  }
  if (brandHas(/^Safari$/i)) return "safari";
  return "other";
}

function browserBrands(userAgentData) {
  const names = [];
  for (const list of [userAgentData?.brands, userAgentData?.fullVersionList]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const brand = typeof entry === "string" ? entry : entry?.brand;
      if (brand) names.push(String(brand));
    }
  }
  return names;
}

export function selectExtensionProbes(catalog, { userAgent = "", userAgentData = null } = {}) {
  const family = detectBrowserFamily(userAgent, userAgentData);
  const probes = Array.isArray(catalog?.probes) ? catalog.probes : [];
  const max = catalog?.max_probes;
  if (!Number.isInteger(max) || probes.length > max) {
    return {
      browserFamily: family,
      idProbing: "refused",
      probes: [],
      reason: `The probe list has ${probes.length} entries, above max_probes ${max}, so no extension ids were probed.`
    };
  }
  if (family === "safari") {
    return {
      browserFamily: family,
      idProbing: "unsupported",
      probes: [],
      reason: "Safari extension ids are per-launch UUIDs on safari-web-extension://, so this page does not probe them."
    };
  }
  if (family === "firefox") {
    return {
      browserFamily: family,
      idProbing: "unsupported",
      probes: [],
      reason: "Firefox extension ids are per-profile UUIDs on moz-extension://, so this page does not probe them."
    };
  }
  if (family !== "chromium" && family !== "edge") {
    return {
      browserFamily: family,
      idProbing: "unsupported",
      probes: [],
      reason: "This browser does not use a stable chrome-extension id, so this page does not probe extension ids."
    };
  }
  const selected = probes.filter((probe) => (
    family === "edge" ? probe.store === "chrome" || probe.store === "edge" : probe.store === "chrome"
  ));
  if (selected.length > max) {
    return {
      browserFamily: family,
      idProbing: "refused",
      probes: [],
      reason: `The probe list has ${selected.length} entries, above max_probes ${max}, so no extension ids were probed.`
    };
  }
  return {
    browserFamily: family,
    idProbing: "ran",
    probes: selected.map((probe) => ({ ...probe })),
    reason: null
  };
}

export function discoveryMethod(idProbeRan, idFreeRan) {
  if (idProbeRan && idFreeRan) return "both";
  if (idProbeRan) return "id_probe";
  if (idFreeRan) return "id_free";
  return "none";
}

export function probeRequestFromCatalog(entry) {
  const path = String(entry.resource_path || "").replace(/^\//, "");
  const request = {
    name: entry.display_name,
    url: `chrome-extension://${entry.extension_id}/${path}`,
    kind: entry.method === "frame" ? "fetch" : entry.method,
    product_id: entry.product_id,
    store: entry.store
  };
  if (entry.category) request.category = entry.category;
  return request;
}

function publicProbeResult(probe, detected, reason) {
  const result = {
    name: probe.name,
    kind: probe.kind === "frame" ? "fetch" : probe.kind,
    detected: detected === true
  };
  if (probe.product_id) result.product_id = probe.product_id;
  if (probe.store) result.store = probe.store;
  if (probe.category) result.category = probe.category;
  if (result.detected && probe.url) result.url = probe.url;
  if (!result.detected) result.reason = reason || "miss";
  return result;
}

function reportProbeResult(result) {
  const row = {
    name: result.name,
    kind: result.kind === "frame" ? "fetch" : result.kind,
    detected: result.detected === true
  };
  if (result.product_id) row.product_id = result.product_id;
  if (result.store) row.store = result.store;
  if (result.category) row.category = result.category;
  if (row.detected && result.url) row.url = result.url;
  return row;
}

function inconclusiveFrom(probe, reason) {
  const row = {
    name: probe.name || "Probe not started",
    reason
  };
  if (probe.product_id) row.product_id = probe.product_id;
  if (probe.store) row.store = probe.store;
  if (probe.category) row.category = probe.category;
  return row;
}

// Image, style preload, or fetch. An iframe load also fires for a blocked
// chrome-extension:// URL, so frame-like targets use fetch. A timeout or a failed
// response is not detected.
export function probeExtensionResource(probe, overrides = {}) {
  const timeoutMs = overrides.timeoutMs ?? 900;
  const ImageCtor = overrides.Image || globalThis.Image;
  const doc = overrides.document || globalThis.document;
  const fetchImpl = overrides.fetch || globalThis.fetch?.bind(globalThis);
  const setTimeoutFn = overrides.setTimeout || globalThis.setTimeout.bind(globalThis);
  const clearTimeoutFn = overrides.clearTimeout || globalThis.clearTimeout.bind(globalThis);
  const AbortControllerCtor = overrides.AbortController || globalThis.AbortController;
  const kind = probe.kind === "frame" ? "fetch" : probe.kind;

  return new Promise((resolve) => {
    let settled = false;
    let element = null;
    let timer = null;
    const finish = (detected, reason = "miss") => {
      if (settled) return;
      settled = true;
      if (timer != null) clearTimeoutFn(timer);
      if (element?.remove) element.remove();
      resolve(publicProbeResult(probe, detected, detected ? undefined : reason));
    };
    const controller = typeof AbortControllerCtor === "function" ? new AbortControllerCtor() : null;
    timer = setTimeoutFn(() => {
      controller?.abort();
      finish(false, "timeout");
    }, timeoutMs);

    if (kind === "image") {
      if (typeof ImageCtor !== "function") {
        finish(false);
        return;
      }
      try {
        element = new ImageCtor();
        element.onload = () => finish(true);
        element.onerror = () => finish(false);
        element.src = probe.url;
      } catch {
        finish(false);
      }
      return;
    }

    if (kind === "style") {
      if (!doc?.createElement || !doc.head?.appendChild) {
        finish(false);
        return;
      }
      try {
        element = doc.createElement("link");
        element.rel = "preload";
        element.as = "style";
        element.onload = () => finish(true);
        element.onerror = () => finish(false);
        element.href = probe.url;
        doc.head.appendChild(element);
      } catch {
        finish(false);
      }
      return;
    }

    if (typeof fetchImpl !== "function") {
      finish(false);
      return;
    }
    try {
      fetchImpl(probe.url, controller ? { signal: controller.signal } : {})
        .then((response) => finish(response?.ok === true), () => finish(false));
    } catch {
      finish(false);
    }
  });
}

export async function probeInBatches(probes, options) {
  const list = Array.isArray(probes) ? probes : [];
  const batchSize = Math.max(1, Number(options?.batchSize) || 1);
  const budgetMs = Number(options?.globalBudgetMs);
  const now = options?.now || (() => Date.now());
  const startedAt = now();
  const results = [];
  let skipped = 0;
  let skippedProbes = [];
  for (let index = 0; index < list.length; index += batchSize) {
    if (Number.isFinite(budgetMs) && now() - startedAt >= budgetMs) {
      skippedProbes = list.slice(index);
      skipped += skippedProbes.length;
      break;
    }
    const batch = list.slice(index, index + batchSize);
    const batchResults = await Promise.all(batch.map(async (item) => {
      try {
        const result = await options.probe(item);
        if (result && typeof result === "object" && "detected" in result) {
          if (result.detected === true) {
            const hit = { ...result };
            delete hit.reason;
            return hit;
          }
          return { ...result, detected: false, reason: result.reason || "miss" };
        }
        return publicProbeResult(item, result === true, result === true ? undefined : "miss");
      } catch {
        return publicProbeResult(item, false, "miss");
      }
    }));
    results.push(...batchResults);
  }
  return { results, skipped, skippedProbes };
}

export function collectSchemeHits(doc) {
  const blob = extensionSchemeBlob(doc).toLowerCase();
  const schemeHits = [];
  for (const [needle, scheme, label] of SCHEMES) {
    const count = countOccurrences(blob, needle);
    if (count > 0) schemeHits.push({ scheme, count, class: label });
  }
  return schemeHits;
}

function extensionSchemeBlob(doc) {
  if (!doc) return "";
  const root = doc.documentElement || doc.body;
  if (root && typeof root.outerHTML === "string") return root.outerHTML;
  const parts = [];
  walkNode(root || doc, parts);
  return parts.join("\n");
}

function walkNode(node, parts) {
  if (!node || typeof node !== "object") return;
  if (typeof node.nodeValue === "string") parts.push(node.nodeValue);
  if (node.attributes) {
    const attrs = Array.isArray(node.attributes) ? node.attributes : [...node.attributes];
    for (const attr of attrs) {
      parts.push(`${attr.name || attr.nodeName || ""}=${attr.value || attr.nodeValue || ""}`);
    }
  }
  const kids = node.childNodes || node.children;
  if (kids) {
    for (const kid of kids) walkNode(kid, parts);
  } else if (typeof node.textContent === "string") {
    parts.push(node.textContent);
  }
}

function countOccurrences(haystack, needle) {
  const text = String(haystack || "");
  const target = String(needle || "").toLowerCase();
  if (!target) return 0;
  let count = 0;
  let index = 0;
  while (index < text.length) {
    const found = text.indexOf(target, index);
    if (found === -1) break;
    count += 1;
    index = found + target.length;
  }
  return count;
}

export function blockerSignal(bait, style) {
  if (style) {
    const display = String(style.display || "");
    const visibility = String(style.visibility || "");
    if (display === "none" || visibility === "hidden" || visibility === "collapse") return true;
    const height = String(style.height || "");
    const width = String(style.width || "");
    if (height === "0" || height === "0px" || width === "0" || width === "0px") return true;
    // A positive computed size is the stock-browser case, including an off-screen bait.
    if (parsePx(height) > 0 || parsePx(width) > 0) return false;
  }
  return bait?.offsetHeight === 0 && bait?.offsetWidth === 0;
}

function parsePx(value) {
  if (!/^-?\d+(\.\d+)?px$/.test(value)) return null;
  return Number.parseFloat(value);
}

export function collectIdFreeFindings(doc, getComputedStyle) {
  const schemeHits = collectSchemeHits(doc);
  return {
    schemeHits,
    contentBlocker: detectContentBlocker(doc, getComputedStyle)
  };
}

function detectContentBlocker(doc, getComputedStyle) {
  if (!doc?.body?.appendChild || typeof doc.createElement !== "function") return null;
  const bait = doc.createElement("div");
  bait.className = "adsbox";
  bait.textContent = "tells content blocker bait";
  bait.setAttribute?.("data-tells-probe", "content-blocker-bait");
  bait.setAttribute?.("aria-hidden", "true");
  if (bait.style) {
    bait.style.cssText = "position:absolute;left:-10000px;top:0;width:2px;height:2px;pointer-events:none;";
  }
  doc.body.appendChild(bait);
  let active = false;
  try {
    const style = typeof getComputedStyle === "function" ? getComputedStyle(bait) : null;
    active = blockerSignal(bait, style);
  } catch {
    active = false;
  } finally {
    bait.remove?.();
  }
  return active ? { active: true, class: CONTENT_BLOCKER_CLASS } : null;
}

function limitationLines(selection, budgetSkipped) {
  const lines = [];
  if (selection.reason) lines.push(selection.reason);
  lines.push("Disabled extensions are invisible to these probes.");
  lines.push("A resource that does not load is not proof the extension is absent. The path may have changed, the matches list may exclude this site, the extension may use use_dynamic_url, or the page content security policy may block the request.");
  if (budgetSkipped > 0) {
    lines.push(`${budgetSkipped} probes were not started because the time budget ran out. A probe that was not started is not a result.`);
  }
  return lines;
}

export async function collectExtensions(env = globalThis, catalog = EXTENSION_PROBE_CATALOG) {
  const nav = env?.navigator || {};
  const selection = selectExtensionProbes(catalog, {
    userAgent: nav.userAgent || "",
    userAgentData: nav.userAgentData || null
  });
  const hooks = env?.probeHooks || {};
  let rawResults = [];
  let budgetSkipped = 0;
  let skippedProbes = [];
  if (selection.idProbing === "ran") {
    const batched = await probeInBatches(selection.probes.map(probeRequestFromCatalog), {
      batchSize: catalog.batch_size,
      globalBudgetMs: catalog.global_budget_ms,
      now: hooks.now || (() => Date.now()),
      probe: (request) => probeExtensionResource(request, {
        timeoutMs: catalog.probe_timeout_ms,
        Image: hooks.Image,
        document: hooks.document || env.document,
        fetch: hooks.fetch,
        setTimeout: hooks.setTimeout,
        clearTimeout: hooks.clearTimeout,
        AbortController: hooks.AbortController
      })
    });
    rawResults = batched.results;
    budgetSkipped = batched.skipped;
    skippedProbes = batched.skippedProbes || [];
  }
  const doc = hooks.document || env?.document;
  const getComputedStyle = hooks.getComputedStyle || env?.getComputedStyle?.bind?.(env);
  const idFree = collectIdFreeFindings(doc, getComputedStyle);
  const results = rawResults.map(reportProbeResult);
  const detected = results.filter((item) => item.detected).map(({ name, url, kind, category }) => {
    const hit = { name, url, kind };
    if (category) hit.category = category;
    return hit;
  });
  const inconclusive = [
    ...rawResults.filter((item) => !item.detected).map((item) => inconclusiveFrom(item, item.reason || "miss")),
    ...skippedProbes.map((probe) => inconclusiveFrom(probe, "skipped"))
  ];
  const report = {
    catalog_version: String(catalog.catalog_version || ""),
    enabled: true,
    browserFamily: selection.browserFamily,
    idProbing: selection.idProbing,
    method: discoveryMethod(selection.idProbing === "ran", true),
    checked: results.length,
    detectedCount: detected.length,
    budgetSkipped,
    probe_timeout_ms: catalog.probe_timeout_ms,
    batch_size: catalog.batch_size,
    global_budget_ms: catalog.global_budget_ms,
    results,
    detected,
    inconclusive,
    idFree,
    limitations: limitationLines(selection, budgetSkipped),
    note: PARTIAL_PROBE_NOTE
  };
  report.insights = buildExtensionInsights(report);
  return report;
}
