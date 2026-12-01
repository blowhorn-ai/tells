import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scoreReport } from "../src/report-verdict.js";
import {
  collectExtensions,
  probeExtensionResource,
  probeInBatches,
  selectExtensionProbes
} from "../public/collect-extensions.js";
import { extensionProbeSummaryHtml } from "../public/surface-ui.js";
import { buildExtensionProbeSummary } from "../public/surface-view-model.js";

const catalog = JSON.parse(readFileSync(new URL("../schemas/extension-probes.json", import.meta.url), "utf8"));

const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const EDGE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0";
const FIREFOX_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0";
const SAFARI_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";

const CLEAN_STYLE = { display: "block", visibility: "visible", height: "2px", width: "2px" };
const HIDDEN_STYLE = { display: "none", visibility: "visible", height: "0px", width: "0px" };

afterEach(() => {
  vi.useRealTimers();
});

function fakeDocument(html) {
  const created = [];
  return {
    documentElement: { outerHTML: html },
    body: { appendChild(node) { created.push(node); } },
    createElement() {
      return {
        style: {},
        className: "",
        textContent: "",
        attributes: {},
        removed: false,
        setAttribute(name, value) { this.attributes[name] = value; },
        remove() { this.removed = true; }
      };
    },
    created
  };
}

function immediateHooks(doc, style) {
  return {
    document: doc,
    getComputedStyle: () => style,
    setTimeout: (fn) => {
      fn();
      return 0;
    },
    clearTimeout() {},
    fetch: async () => ({ ok: false }),
    Image: class {
      set src(_) { this.onerror?.(); }
    }
  };
}

describe("probeExtensionResource", () => {
  it("detects an image load and ignores an error or a timeout", async () => {
    vi.useFakeTimers();
    let image;
    class Image {
      constructor() { image = this; }
      set src(_) {}
    }
    const probe = { name: "MetaMask", url: "chrome-extension://x/images/icon-64.png", kind: "image" };

    const loaded = probeExtensionResource(probe, { Image, timeoutMs: 900 });
    image.onload();
    await expect(loaded).resolves.toMatchObject({ detected: true, name: "MetaMask", url: probe.url });

    const missed = probeExtensionResource(probe, { Image, timeoutMs: 900 });
    image.onerror();
    const missedResult = await missed;
    expect(missedResult.detected).toBe(false);
    expect(missedResult.url).toBeUndefined();

    const timed = probeExtensionResource(probe, { Image, timeoutMs: 900 });
    await vi.advanceTimersByTimeAsync(900);
    const timedResult = await timed;
    expect(timedResult.detected).toBe(false);
    expect(timedResult.url).toBeUndefined();
  });

  it("detects a successful fetch and ignores a failed fetch", async () => {
    const probe = { name: "LastPass", url: "chrome-extension://x/overlay.html", kind: "fetch" };
    const ok = await probeExtensionResource(probe, { timeoutMs: 900, fetch: async () => ({ ok: true }) });
    expect(ok).toMatchObject({ detected: true, url: probe.url, kind: "fetch" });

    const badStatus = await probeExtensionResource(probe, { timeoutMs: 900, fetch: async () => ({ ok: false }) });
    expect(badStatus.detected).toBe(false);
    expect(badStatus.url).toBeUndefined();

    const rejected = await probeExtensionResource(probe, {
      timeoutMs: 900,
      fetch: async () => { throw new Error("blocked"); }
    });
    expect(rejected.detected).toBe(false);
  });

  it("does not detect a fetch that times out", async () => {
    vi.useFakeTimers();
    const pending = probeExtensionResource(
      { name: "LastPass", url: "chrome-extension://x/overlay.html", kind: "fetch" },
      { timeoutMs: 900, fetch: () => new Promise(() => {}) }
    );
    await vi.advanceTimersByTimeAsync(900);
    await expect(pending).resolves.toMatchObject({ detected: false });
  });
});

describe("probe batching", () => {
  const probes = Array.from({ length: 6 }, (_, index) => ({ name: `p${index}`, kind: "fetch", url: `u${index}` }));

  it("does not start the whole list at once", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let finished = 0;
    let startedWhileNoneFinished = 0;
    const batched = await probeInBatches(probes, {
      batchSize: 2,
      globalBudgetMs: 4000,
      now: () => 0,
      probe: async (item) => {
        if (finished === 0) startedWhileNoneFinished += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        finished += 1;
        return { name: item.name, kind: item.kind, detected: false };
      }
    });
    expect(startedWhileNoneFinished).toBe(2);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(finished).toBe(probes.length);
    expect(batched.results).toHaveLength(probes.length);
  });

  it("stops starting probes once the time budget is spent", async () => {
    let calls = 0;
    let clock = 0;
    const batched = await probeInBatches(probes, {
      batchSize: 2,
      globalBudgetMs: 100,
      now: () => clock,
      probe: async (item) => {
        calls += 1;
        clock += 60;
        return { name: item.name, kind: item.kind, detected: false };
      }
    });
    expect(calls).toBe(2);
    expect(batched.skipped).toBe(4);
    expect(batched.results).toHaveLength(2);
  });
});

describe("collectExtensions", () => {
  it("selects no id probes on Safari and Firefox, and still reports id-free hits", async () => {
    const firefoxUuid = "11111111-2222-4333-8444-555555555555";
    const safariUuid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const firefoxDoc = fakeDocument(`<img src="moz-extension://${firefoxUuid}/icon.png">`);
    const safariDoc = fakeDocument(`<a href="safari-web-extension://${safariUuid}/page.html">x</a>`);

    const firefox = await collectExtensions({
      navigator: { userAgent: FIREFOX_UA },
      document: firefoxDoc,
      getComputedStyle: () => HIDDEN_STYLE
    }, catalog);
    const safari = await collectExtensions({
      navigator: { userAgent: SAFARI_UA },
      document: safariDoc,
      getComputedStyle: () => CLEAN_STYLE
    }, catalog);

    expect(selectExtensionProbes(catalog, { userAgent: FIREFOX_UA }).probes).toEqual([]);
    expect(selectExtensionProbes(catalog, { userAgent: SAFARI_UA }).probes).toEqual([]);
    expect(firefox).toMatchObject({
      browserFamily: "firefox",
      idProbing: "unsupported",
      checked: 0,
      detectedCount: 0,
      results: []
    });
    expect(firefox.idFree.schemeHits).toEqual([
      { scheme: "moz-extension", count: 1, class: "firefox extension scheme url" }
    ]);
    expect(firefox.idFree.contentBlocker).toEqual({
      active: true,
      class: "a content blocker appears to be active"
    });
    expect(JSON.stringify(firefox.idFree)).not.toContain(firefoxUuid);
    expect(firefox.limitations.join(" ")).toMatch(/moz-extension:\/\//);
    expect(firefox.limitations.join(" ")).toMatch(/not proof the extension is absent/);
    expect(firefoxDoc.created[0].removed).toBe(true);
    expect(firefoxDoc.created[0].textContent).toBe("tells content blocker bait");

    expect(safari).toMatchObject({ browserFamily: "safari", idProbing: "unsupported", results: [] });
    expect(safari.idFree.schemeHits).toEqual([
      { scheme: "safari-web-extension", count: 1, class: "safari extension scheme url" }
    ]);
    expect(safari.idFree.contentBlocker).toBeNull();
    expect(JSON.stringify(safari.idFree)).not.toContain(safariUuid);
  });

  it("reports nothing on a clean document when the bait stays visible", async () => {
    const doc = fakeDocument("<html><body><p>Hello</p></body></html>");
    const result = await collectExtensions({
      navigator: { userAgent: SAFARI_UA },
      document: doc,
      getComputedStyle: () => CLEAN_STYLE
    }, catalog);
    expect(result.detectedCount).toBe(0);
    expect(result.results).toEqual([]);
    expect(result.idFree.schemeHits).toEqual([]);
    expect(result.idFree.contentBlocker).toBeNull();
    expect(doc.created[0].removed).toBe(true);
  });

  it("on Chrome and Edge runs the catalog under the cap and does not treat a miss as a url to show", async () => {
    const doc = fakeDocument("<html><body><p>Hello</p></body></html>");
    const chrome = await collectExtensions({
      navigator: { userAgent: CHROME_UA },
      document: doc,
      probeHooks: immediateHooks(doc, CLEAN_STYLE)
    }, catalog);
    const edge = await collectExtensions({
      navigator: { userAgent: EDGE_UA },
      document: doc,
      probeHooks: immediateHooks(doc, CLEAN_STYLE)
    }, catalog);

    expect(chrome.idProbing).toBe("ran");
    expect(chrome.checked).toBe(catalog.probes.filter((entry) => entry.store === "chrome").length);
    expect(chrome.detectedCount).toBe(0);
    expect(chrome.results.every((row) => row.detected === false && row.url === undefined)).toBe(true);
    expect(chrome.idFree.contentBlocker).toBeNull();
    expect(JSON.stringify(chrome.results)).not.toContain("chrome-extension://");

    expect(edge.checked).toBe(catalog.probes.length);
    expect(edge.results.filter((row) => row.product_id === "google-translate").map((row) => row.store)).toEqual(["chrome"]);
    expect(edge.results.filter((row) => row.product_id === "grammarly").map((row) => row.store).sort()).toEqual(["chrome", "edge"]);
    expect(edge.checked).toBeLessThanOrEqual(catalog.max_probes);
  });
});

describe("extension display and score", () => {
  it("renders named rows and id-free classes without miss urls", () => {
    const summary = buildExtensionProbeSummary({
      client: {
        surfaces: {
          extensions: {
            enabled: true,
            checked: 0,
            detectedCount: 1,
            browserFamily: "firefox",
            idProbing: "unsupported",
            note: "This is a partial probe of known public resources and visible side effects, not a complete inventory.",
            limitations: ["A resource that does not load is not proof the extension is absent."],
            results: [
              { name: "Grammarly", detected: true, url: "chrome-extension://kbfnbcaeplbcioakkpcpgfkobkghlhen/src/css/Grammarly-fonts.styles.css", kind: "style" },
              { name: "LastPass", detected: false, kind: "fetch" }
            ],
            idFree: {
              schemeHits: [{ scheme: "moz-extension", count: 1, class: "firefox extension scheme url" }],
              contentBlocker: { active: true, class: "a content blocker appears to be active" }
            }
          }
        }
      }
    });
    const html = extensionProbeSummaryHtml(summary);
    expect(html).toContain("Grammarly");
    expect(html).toContain(">found<");
    expect(html).toContain("LastPass");
    expect(html).toContain(">not found<");
    expect(html).toContain("not a complete inventory");
    expect(html).toContain("1 firefox extension scheme url");
    expect(html).toContain("a content blocker appears to be active");
    expect(html).toContain("not supported in this browser");
    expect(html).not.toContain("chrome-extension://");
    expect(html).not.toContain("likely_bot");
  });

  it("does not move a password manager, translator, or content blocker toward likely_bot", () => {
    const base = {
      server: { userAgent: CHROME_UA },
      client: {
        browser: { userAgent: CHROME_UA },
        surfaces: { extensions: { enabled: true, checked: 10, detectedCount: 0, results: [] } }
      }
    };
    const withHits = structuredClone(base);
    withHits.client.surfaces.extensions = {
      enabled: true,
      checked: 19,
      detectedCount: 3,
      detected: [
        { name: "1Password", url: "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/app/app.html", kind: "fetch" },
        { name: "Google Translate", url: "chrome-extension://aapbdbdomjkkjkaonfhkkikfgjllcleb/popup_css_compiled.css", kind: "style" },
        { name: "uBlock Origin", url: "chrome-extension://cjpalhdlnbpafiamejdnhcphjbkeiagm/img/icon_128.png", kind: "image" }
      ],
      idFree: { contentBlocker: { active: true, class: "a content blocker appears to be active" } },
      results: []
    };
    const clean = scoreReport(base);
    const busy = scoreReport(withHits);
    expect(busy.score).toBe(clean.score);
    expect(busy.classification).toBe(clean.classification);
    expect(busy.reasons.map((reason) => reason.id)).toEqual(clean.reasons.map((reason) => reason.id));
  });

  it("explains the partial probe on the methodology page", () => {
    const page = readFileSync(new URL("../public/methodology/index.html", import.meta.url), "utf8");
    expect(page).toContain("not a complete inventory");
    expect(page).toContain("use_dynamic_url");
    expect(page).toContain("safari-web-extension://");
    expect(page).toContain("moz-extension://");
    expect(page).toContain("likely_bot");
    expect(page).not.toContain("\u2014");
    expect(page).not.toContain("\u2013");
  });
});
