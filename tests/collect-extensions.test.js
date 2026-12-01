import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectionMatrix, scoreReport } from "../src/report-verdict.js";
import {
  collectExtensions,
  probeExtensionResource,
  probeInBatches,
  selectExtensionProbes
} from "../public/collect-extensions.js";
import { buildExtensionInsights } from "../public/extension-insights.js";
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
    expect(missedResult.reason).toBe("miss");
    expect(missedResult.url).toBeUndefined();

    const timed = probeExtensionResource(probe, { Image, timeoutMs: 900 });
    await vi.advanceTimersByTimeAsync(900);
    const timedResult = await timed;
    expect(timedResult.detected).toBe(false);
    expect(timedResult.reason).toBe("timeout");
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

    expect(safari).toMatchObject({ browserFamily: "safari", idProbing: "unsupported", method: "id_free", results: [] });
    expect(safari.insights.find((item) => item.id === "safari_unsupported").text).toMatch(/safari-web-extension/);
    expect(safari.insights.find((item) => item.id === "no_named_detections")).toBeUndefined();
    expect(firefox.method).toBe("id_free");
    expect(firefox.insights.find((item) => item.id === "firefox_unsupported").text).toMatch(/moz-extension/);
    expect(firefox.insights.find((item) => item.id === "content_blocker").text).toBe("A content blocker is hiding bait elements.");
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
    expect(chrome.method).toBe("both");
    expect(chrome.catalog_version).toBe(catalog.catalog_version);
    expect(chrome.probe_timeout_ms).toBe(catalog.probe_timeout_ms);
    expect(chrome.batch_size).toBe(catalog.batch_size);
    expect(chrome.global_budget_ms).toBe(catalog.global_budget_ms);
    expect(chrome.checked).toBe(catalog.probes.filter((entry) => entry.store === "chrome").length);
    expect(chrome.detectedCount).toBe(0);
    expect(chrome.results.every((row) => row.detected === false && row.url === undefined && row.reason === undefined && row.category)).toBe(true);
    expect(chrome.results.find((row) => row.product_id === "google-translate").category).toBe("translator");
    expect(chrome.inconclusive).toHaveLength(chrome.results.length);
    expect(chrome.insights).toEqual(buildExtensionInsights(chrome));
    expect(chrome.idFree.contentBlocker).toBeNull();
    expect(JSON.stringify(chrome.results)).not.toContain("chrome-extension://");

    expect(edge.checked).toBe(catalog.probes.length);
    expect(edge.results.filter((row) => row.product_id === "google-translate").map((row) => row.store)).toEqual(["chrome"]);
    expect(edge.results.filter((row) => row.product_id === "grammarly").map((row) => row.store).sort()).toEqual(["chrome", "edge"]);
    expect(edge.checked).toBeLessThanOrEqual(catalog.max_probes);
  });

  it("records a resource miss as inconclusive and a budget skip as not started", async () => {
    const doc = fakeDocument("<html><body><p>Hello</p></body></html>");
    const missed = await collectExtensions({
      navigator: { userAgent: CHROME_UA },
      document: doc,
      probeHooks: {
        document: doc,
        getComputedStyle: () => CLEAN_STYLE,
        setTimeout: () => 1,
        clearTimeout() {},
        fetch: async () => ({ ok: false }),
        Image: class {
          set src(_) { this.onerror?.(); }
        }
      }
    }, catalog);
    expect(missed.results.every((row) => row.detected === false && row.url === undefined)).toBe(true);
    expect(missed.inconclusive.every((row) => row.reason === "miss")).toBe(true);
    expect(missed.inconclusive.every((row) => row.url === undefined)).toBe(true);
    expect(missed.insights.find((item) => item.id === "no_named_detections")).toBeTruthy();

    const tiny = { ...catalog, global_budget_ms: 0 };
    const skipped = await collectExtensions({
      navigator: { userAgent: CHROME_UA },
      document: doc,
      probeHooks: {
        document: doc,
        getComputedStyle: () => CLEAN_STYLE,
        now: () => 0,
        setTimeout: () => 1,
        clearTimeout() {},
        fetch: async () => ({ ok: true }),
        Image: class {
          set src(_) { this.onload?.(); }
        }
      }
    }, tiny);
    const chromeCount = catalog.probes.filter((entry) => entry.store === "chrome").length;
    expect(skipped.checked).toBe(0);
    expect(skipped.budgetSkipped).toBe(chromeCount);
    expect(skipped.detectedCount).toBe(0);
    expect(skipped.inconclusive).toHaveLength(chromeCount);
    expect(skipped.inconclusive.every((row) => row.reason === "skipped" && row.url === undefined && row.category)).toBe(true);
    expect(skipped.insights.find((item) => item.id === "count").text).toMatch(/time budget/);
    expect(skipped.insights.find((item) => item.id === "no_named_detections")).toBeUndefined();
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
    expect(html).toContain(">inconclusive<");
    expect(html).not.toContain("not found");
    expect(html).toContain("Firefox cannot be ID-probed");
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
      method: "both",
      idProbing: "ran",
      browserFamily: "chromium",
      catalog_version: "1.0.1",
      checked: 19,
      detectedCount: 3,
      detected: [
        { name: "1Password", url: "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/app/app.html", kind: "fetch", category: "password_manager" },
        { name: "Google Translate", url: "chrome-extension://aapbdbdomjkkjkaonfhkkikfgjllcleb/popup_css_compiled.css", kind: "style", category: "translator" },
        { name: "uBlock Origin", url: "chrome-extension://cjpalhdlnbpafiamejdnhcphjbkeiagm/img/icon_128.png", kind: "image", category: "content_blocker" }
      ],
      idFree: { contentBlocker: { active: true, class: "a content blocker appears to be active" } },
      results: [
        { name: "1Password", detected: true, category: "password_manager", kind: "fetch" },
        { name: "Google Translate", detected: true, category: "translator", kind: "style" },
        { name: "uBlock Origin", detected: true, category: "content_blocker", kind: "image" }
      ]
    };
    withHits.client.surfaces.extensions.insights = buildExtensionInsights(withHits.client.surfaces.extensions);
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
    expect(page).toContain("JSON export");
    expect(page).toContain("inconclusive rows");
    expect(page).toContain("omit probe hits");
    expect(page).toContain("issue 106");
    expect(page).not.toContain("\u2014");
    expect(page).not.toContain("\u2013");
  });

  it("labels misses, timeouts, and budget skips inconclusive, not as not found", () => {
    const summary = buildExtensionProbeSummary({
      client: {
        surfaces: {
          extensions: {
            enabled: true,
            checked: 2,
            detectedCount: 0,
            method: "both",
            catalog_version: "1.0.1",
            browserFamily: "chromium",
            idProbing: "ran",
            probe_timeout_ms: 900,
            batch_size: 4,
            global_budget_ms: 4000,
            budgetSkipped: 1,
            note: "This is a partial probe of known public resources and visible side effects, not a complete inventory.",
            limitations: [],
            results: [
              { name: "LastPass", detected: false, category: "password_manager", kind: "fetch" },
              { name: "Dark Reader", detected: false, category: "appearance", kind: "image" }
            ],
            inconclusive: [
              { name: "LastPass", reason: "miss", category: "password_manager" },
              { name: "Dark Reader", reason: "timeout", category: "appearance" },
              { name: "MetaMask", reason: "skipped", category: "wallet" }
            ],
            idFree: { schemeHits: [], contentBlocker: null }
          }
        }
      }
    });
    const html = extensionProbeSummaryHtml(summary);
    expect(html).toContain("Catalog");
    expect(html).toContain("1.0.1");
    expect(html).toContain("ID probes and side effects");
    expect(html).toContain("900 ms");
    expect(html).toContain("4000 ms");
    expect(html).toContain("LastPass (password manager)");
    expect(html).toContain(">inconclusive<");
    expect(html).toContain("inconclusive, timed out");
    expect(html).toContain("inconclusive, not started");
    expect(html).toContain("Dark Reader (appearance)");
    expect(html).toContain("MetaMask (wallet)");
    expect(html).not.toContain("not found");
    expect(html).not.toContain("chrome-extension://");
    expect(summary.insights.map((item) => item.id)).toEqual(expect.arrayContaining(["count", "partial_probe"]));
    expect(summary.insights.find((item) => item.id === "count").text).toMatch(/time budget/);
  });
});

describe("extension insights", () => {
  function extensions(overrides) {
    return {
      enabled: true,
      method: "both",
      idProbing: "ran",
      browserFamily: "chromium",
      checked: 10,
      detectedCount: 0,
      budgetSkipped: 0,
      results: [],
      detected: [],
      idFree: { schemeHits: [], contentBlocker: null },
      ...overrides
    };
  }

  function text(overrides) {
    return buildExtensionInsights(extensions(overrides)).map((item) => item.text).join(" ");
  }

  it("describes a password manager, a writing assistant, a translator, and informational categories", () => {
    const insights = buildExtensionInsights(extensions({
      detectedCount: 6,
      results: [
        { name: "1Password", detected: true, category: "password_manager" },
        { name: "Grammarly", detected: true, category: "writing_assistant" },
        { name: "Google Translate", detected: true, category: "translator" },
        { name: "React Developer Tools", detected: true, category: "developer" },
        { name: "MetaMask", detected: true, category: "wallet" },
        { name: "Dark Reader", detected: true, category: "appearance" }
      ]
    }));
    const byId = Object.fromEntries(insights.map((item) => [item.id, item.text]));
    expect(byId.password_manager).toBe("A password manager is present, which is typical of real users.");
    expect(byId.writing_assistant).toBe("A writing assistant is present, which is typical of real users and is not a bot signal.");
    expect(byId.translator).toBe("A translator extension is present, which is common for real users and is not a bot signal.");
    expect(byId.developer).toBe("A developer extension is present. That is informational and is not scored.");
    expect(byId.wallet).toBe("A wallet extension is present. That is informational and is not scored.");
    expect(byId.appearance).toBe("An appearance extension is present. That is informational and is not scored.");
    expect(byId.no_named_detections).toBeUndefined();
    const blob = insights.map((item) => item.text).join(" ");
    expect(blob).not.toMatch(/1Password|Grammarly|MetaMask|Bitwarden|LastPass|uBlock/);
    expect(blob).not.toContain("\u2014");
    expect(blob).not.toContain("\u2013");
  });

  it("says zero named detections after id probes ran, without calling that proof of automation", () => {
    const blob = text({});
    expect(blob).toContain("No named extensions were detected.");
    expect(blob).toContain("not proof of automation");
    expect(blob).toContain("This run found 0 named extensions");
    expect(blob).toContain("after checking 10 resources");
  });

  it("explains Safari and Firefox id probing without treating a miss as absence", () => {
    const safari = text({ method: "id_free", idProbing: "unsupported", browserFamily: "safari", checked: 0 });
    expect(safari).toContain("Safari cannot be ID-probed.");
    expect(safari).toContain("per-launch or per-install UUIDs on safari-web-extension URLs");
    expect(safari).not.toContain("No named extensions were detected.");

    const firefox = text({ method: "id_free", idProbing: "unsupported", browserFamily: "firefox", checked: 0 });
    expect(firefox).toContain("Firefox cannot be ID-probed.");
    expect(firefox).toContain("per-profile UUIDs on moz-extension URLs");
    expect(firefox).toContain("The id-free pass looked for extension-scheme URLs and a content-blocker bait.");
  });

  it("reports a content blocker from bait, or from a named hit when bait stayed visible", () => {
    const bait = text({
      idFree: { schemeHits: [], contentBlocker: { active: true, class: "a content blocker appears to be active" } },
      detectedCount: 1,
      results: [{ name: "uBlock Origin", detected: true, category: "content_blocker" }]
    });
    expect(bait).toContain("A content blocker is hiding bait elements.");
    expect(bait).not.toContain("A content blocker is present, which is common for real users.");

    const named = text({
      detectedCount: 1,
      results: [{ name: "uBlock Origin", detected: true, category: "content_blocker" }]
    });
    expect(named).toContain("A content blocker is present, which is common for real users.");
    expect(named).not.toContain("hiding bait elements");
  });

  it("says budget skips are inconclusive and keeps the partial-probe caveat", () => {
    const blob = text({ budgetSkipped: 4, checked: 2 });
    expect(blob).toContain("Some probes did not start because the time budget ran out, and those are inconclusive.");
    expect(blob).toContain("This is a partial probe of a short public list, not a complete inventory.");
    expect(blob).toContain("Misses are inconclusive");
    expect(blob).toContain("use_dynamic_url");
  });

  it("mentions the id-free pass only when that pass ran", () => {
    expect(text({ method: "both" })).toContain("The id-free pass looked for extension-scheme URLs and a content-blocker bait.");
    expect(text({ method: "id_free", idProbing: "unsupported", browserFamily: "other", checked: 0 })).toContain("The id-free pass looked for extension-scheme URLs");
    expect(text({ method: "id_probe" })).not.toContain("The id-free pass looked for");
    expect(text({ method: "none", idProbing: "refused", checked: 0 })).not.toContain("The id-free pass looked for");
    expect(text({ method: "id_probe" })).toContain("No named extensions were detected.");
    expect(text({ method: "none", idProbing: "refused", checked: 0 })).not.toContain("No named extensions were detected.");
  });
});

describe("extension discovery stays display-only", () => {
  it("does not put product names in the fingerprint surfaces detection note", () => {
    const note = detectionMatrix({ userAgent: CHROME_UA }, { browser: {} }).find((row) => row.name === "Fingerprint surfaces").notes;
    expect(note).toContain("capped extension discovery");
    expect(note).toContain("display-only");
    expect(note).toContain("inconclusive");
    expect(note).not.toMatch(/Grammarly|uBlock|1Password|MetaMask|Bitwarden|LastPass|Dark Reader|LanguageTool|Google Translate/);
    expect(note).not.toContain("\u2014");
    expect(note).not.toContain("\u2013");
  });
});
