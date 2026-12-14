import { describe, expect, it } from "vitest";
import { buildCheckRows } from "../public/checks-view-model.js";
import {
  classifySideChrome,
  classifyTakeoverOverlay,
  collectTakeoverOverlay,
  createOverlayProbe,
  observeOverlayProbe
} from "../public/takeover-overlay.js";
import { scoreTakeoverOverlay } from "../src/report-verdict.js";

const candidate = (patch = {}) => ({
  tag: "div",
  position: "fixed",
  coverageWidth: 1,
  coverageHeight: 1,
  hitTestBlocked: true,
  addedAfterLoad: true,
  extensionUrl: false,
  pageOwn: false,
  t: 1200,
  ...patch
});

function reasonsFor(evidence) {
  const reasons = [];
  scoreTakeoverOverlay(
    { surfaces: { takeoverOverlay: evidence } },
    (points, id, severity, message, data) => reasons.push({ id, points, severity, data })
  );
  return reasons;
}

describe("takeover overlay classification", () => {
  it("scores a foreign full-viewport hit-test blocker at 12 points, medium", () => {
    const evidence = { scanned: true, candidates: [candidate()] };
    expect(classifyTakeoverOverlay(evidence)).toMatchObject({ coverageWidth: 1, addedAfterLoad: true });
    expect(reasonsFor(evidence).map(({ id, points, severity }) => ({ id, points, severity })))
      .toEqual([{ id: "takeover_overlay", points: 12, severity: "medium" }]);
  });

  it("passes a clean page with no candidates", () => {
    expect(classifyTakeoverOverlay({ scanned: true, candidates: [] })).toBeNull();
    expect(reasonsFor({ scanned: true, candidates: [] })).toEqual([]);
    expect(reasonsFor(undefined)).toEqual([]);
  });

  it("does not fail a consumer extension on its own", () => {
    // A password manager icon and menu, carrying an extension URL, never cover the viewport.
    const icon = candidate({ coverageWidth: 0.02, coverageHeight: 0.03, hitTestBlocked: false, extensionUrl: true });
    const menu = candidate({ coverageWidth: 0.27, coverageHeight: 0.5, hitTestBlocked: false, extensionUrl: true });
    expect(classifyTakeoverOverlay({ scanned: true, candidates: [icon, menu] })).toBeNull();
    // An extension URL alone is extra evidence, never the finding.
    expect(classifyTakeoverOverlay({ scanned: true, candidates: [candidate({ coverageWidth: 0.4, extensionUrl: true })] })).toBeNull();
  });

  it("leaves the page's own overlay, a partial cover and a non-blocking layer alone", () => {
    expect(classifyTakeoverOverlay({ candidates: [candidate({ pageOwn: true })] })).toBeNull();
    expect(classifyTakeoverOverlay({ candidates: [candidate({ coverageWidth: 0.89 })] })).toBeNull();
    expect(classifyTakeoverOverlay({ candidates: [candidate({ coverageHeight: 0.89 })] })).toBeNull();
    expect(classifyTakeoverOverlay({ candidates: [candidate({ hitTestBlocked: false })] })).toBeNull();
    expect(classifyTakeoverOverlay({ candidates: [candidate({ position: "absolute" })] })).toBeNull();
    expect(classifyTakeoverOverlay({ candidates: [candidate({ coverageWidth: "1" })] })).toBeNull();
  });

  it("warns the Remote-control tells row without failing it", () => {
    const reasons = reasonsFor({ scanned: true, candidates: [candidate()] })
      .map((reason) => ({ ...reason, message: "overlay" }));
    const row = buildCheckRows({ verdict: { reasons }, client: { tells: {} } })
      .find((item) => item.name === "Remote-control tells");
    expect(row.status).toBe("warn");
    expect(row.summary).toBe("A foreign overlay covers the page and blocks its controls");
  });
});

// A minimal DOM: just the surface the probe reads.
class FakeElement {
  constructor(tagName, { width = 0, height = 0, style = {}, attrs = {} } = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentElement = null;
    this.rect = { width, height };
    this.style = { position: "static", display: "block", visibility: "visible", pointerEvents: "auto", opacity: "1", ...style };
    this.attrs = attrs;
    this.shadowRoot = null;
  }

  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove(child) {
    this.children = this.children.filter((item) => item !== child);
    child.parentElement = null;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  getAttribute(name) {
    return this.attrs[name] ?? null;
  }

  contains(other) {
    return other === this || this.children.some((child) => child.contains(other));
  }

  querySelectorAll() {
    return this.children.flatMap((child) => [child, ...child.querySelectorAll()]);
  }
}

function fakePage() {
  const documentElement = new FakeElement("html");
  const body = documentElement.append(new FakeElement("body"));
  // The page's own fixed backdrop: full-viewport but pointer-events none.
  body.append(new FakeElement("div", {
    width: 1200, height: 800, style: { position: "fixed", pointerEvents: "none" }
  }));
  const main = body.append(new FakeElement("main", { width: 1100, height: 2000 }));
  const control = main.append(new FakeElement("button", { width: 120, height: 40 }));
  const doc = {
    documentElement,
    body,
    querySelectorAll: () => [documentElement, ...documentElement.querySelectorAll()],
    elementFromPoint: () => doc.hit
  };
  doc.hit = control;
  let observerCallback = null;
  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    getComputedStyle: (element) => element.style,
    MutationObserver: class {
      constructor(callback) { observerCallback = callback; }
      observe() {}
    }
  };
  const probe = observeOverlayProbe(createOverlayProbe(doc), doc, win, () => 1500);
  const added = (node) => observerCallback([{ addedNodes: [node] }]);
  return { doc, win, body, main, control, probe, added };
}

describe("overlay probe on the page", () => {
  it("finds nothing on a clean page, backdrop included", () => {
    const { doc, win, probe } = fakePage();
    const evidence = collectTakeoverOverlay(probe, doc, win, 2000);
    expect(evidence).toEqual({ scanned: true, candidates: [] });
    expect(classifyTakeoverOverlay(evidence)).toBeNull();
  });

  it("records an injected overlay host, and keeps it after removal", () => {
    const { doc, win, body, probe, added } = fakePage();
    const host = body.append(new FakeElement("div", {
      width: 1200, height: 800, style: { position: "fixed" }
    }));
    host.append(new FakeElement("img", { attrs: { src: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/icon.png" } }));
    doc.hit = host;
    added(host);

    const evidence = collectTakeoverOverlay(probe, doc, win, 2000);
    expect(classifyTakeoverOverlay(evidence)).toMatchObject({ addedAfterLoad: true, extensionUrl: true });
    // The extension id itself is never collected.
    expect(JSON.stringify(evidence)).not.toContain("abcdefghijklmnop");

    body.remove(host);
    doc.hit = null;
    const afterRemoval = collectTakeoverOverlay(probe, doc, win, 3000);
    expect(classifyTakeoverOverlay(afterRemoval)).toMatchObject({ addedAfterLoad: true });
  });

  it("does not record a password manager's icon and menu", () => {
    const { doc, win, body, probe, added } = fakePage();
    const icon = body.append(new FakeElement("div", {
      width: 24, height: 24, style: { position: "fixed" },
      attrs: { style: "background-image: url(chrome-extension://abcdefghijklmnopabcdefghijklmnop/icon.png)" }
    }));
    const menu = body.append(new FakeElement("div", {
      width: 320, height: 400, style: { position: "fixed" }
    }));
    added(icon);
    added(menu);
    const evidence = collectTakeoverOverlay(probe, doc, win, 2000);
    expect(evidence.candidates).toEqual([]);
    expect(reasonsFor(evidence)).toEqual([]);
  });

  it("treats a full-viewport layer the page renders in its own container as its own", () => {
    const { doc, win, main, probe } = fakePage();
    const layer = main.append(new FakeElement("div", {
      width: 1200, height: 800, style: { position: "fixed" }
    }));
    doc.hit = layer;
    const evidence = collectTakeoverOverlay(probe, doc, win, 2000);
    expect(evidence.candidates).toHaveLength(1);
    expect(evidence.candidates[0].pageOwn).toBe(true);
    expect(classifyTakeoverOverlay(evidence)).toBeNull();
  });

  it("reports not scanned without a probe from boot", () => {
    const { doc, win } = fakePage();
    expect(collectTakeoverOverlay(null, doc, win, 0)).toEqual({ scanned: false, candidates: [] });
  });
});

describe("side-chrome width gap, displayed only", () => {
  const geo = (outerWidth, innerWidth, t = 0) => ({ t, outerWidth, outerHeight: 838, innerWidth, innerHeight: 751, devicePixelRatio: 2 });

  it("passes a stock maximized Chrome with no side panel and DevTools closed", () => {
    expect(classifySideChrome([geo(1470, 1470)])).toBeNull();
    expect(classifySideChrome([geo(1470, 1470, 0), geo(1470, 1470, 900)])).toBeNull();
    expect(classifySideChrome([])).toBeNull();
    expect(classifySideChrome(undefined)).toBeNull();
  });

  it("shows a persistent narrowed viewport after a resize, unscored", () => {
    const gap = classifySideChrome([geo(1470, 1470, 0), geo(1470, 1110, 800), geo(1470, 1110, 1600)]);
    expect(gap).toEqual({
      widthGap: 360,
      maxWidthGap: 360,
      threshold: 160,
      samplesWithGap: 2,
      persistent: true,
      appearedAfterResize: true,
      scored: false
    });
  });

  it("shows a gap present from load, and drops one that closed", () => {
    expect(classifySideChrome([geo(1470, 1110)])).toMatchObject({ widthGap: 360, persistent: false, appearedAfterResize: false });
    expect(classifySideChrome([geo(1470, 1110, 0), geo(1470, 1470, 900)])).toBeNull();
    expect(classifySideChrome([geo(1470, 1310)])).toBeNull();
  });

  it("is shown on Fingerprint surfaces without warning or scoring", () => {
    const sideChrome = classifySideChrome([geo(1470, 1470, 0), geo(1470, 1110, 800), geo(1470, 1110, 1600)]);
    const row = buildCheckRows({
      verdict: { reasons: [] },
      client: { surfaces: { sideChrome, devtools: { isOpen: true } } }
    }).find((item) => item.name === "Fingerprint surfaces");
    expect(row.status).toBe("pass");
    expect(row.result).toContain("side chrome 360px wide");
    expect(row.result).toContain("not scored");
  });
});
