import { describe, expect, it } from "vitest";
import { buildCheckRows } from "../public/checks-view-model.js";
import {
  classifyInfobarBand,
  GEOMETRY_SAMPLE_LIMIT,
  infobarChanges,
  isChromeBrowser,
  pushGeometry,
  staticInfobarBand
} from "../public/infobar-band.js";
import { scoreInfobarBand } from "../src/report-verdict.js";

const CHROME = [{ brand: "Chromium", version: "158" }, { brand: "Google Chrome", version: "158" }, { brand: "Not_A Brand", version: "24" }];

function geo(outerWidth, outerHeight, innerWidth, innerHeight, t = 0, devicePixelRatio = 2) {
  return { t, outerWidth, outerHeight, innerWidth, innerHeight, devicePixelRatio };
}

// Readings from Google Chrome 158 on a 1470 x 956 MacBook screen, one launch per row.
const measured = {
  plain: geo(1200, 794, 1200, 707),
  bookmarks: geo(1200, 794, 1200, 673),
  unsupportedFlag: geo(1200, 879, 1200, 736),
  automationBar: geo(1200, 794, 1200, 651),
  bookmarksAndFlag: geo(1200, 794, 1200, 617),
  maximized: geo(1470, 838, 1470, 751),
  maximizedFlag: geo(1470, 838, 1470, 695)
};

function reasonsFor(samples, uaData = {}) {
  const reasons = [];
  const client = {
    browser: { userAgentData: { brands: CHROME, platform: "macOS", mobile: false, ...uaData } },
    surfaces: { windowGeometry: { samples, dropped: 0 } }
  };
  scoreInfobarBand(client, (points, id, severity, message, data) => reasons.push({ id, points, severity, data }));
  return reasons;
}

describe("static infobar band on macOS Chrome", () => {
  it("passes a clean window with and without the bookmarks bar, maximized or not", () => {
    for (const sample of [measured.plain, measured.bookmarks, measured.maximized]) {
      expect(staticInfobarBand(sample, { macOS: true })).toBeNull();
    }
  });

  it("finds one infobar over either toolbar height", () => {
    expect(staticInfobarBand(measured.unsupportedFlag, { macOS: true })).toMatchObject({ gap: 143, toolbar: 87, infobar: 56 });
    expect(staticInfobarBand(measured.automationBar, { macOS: true })).toMatchObject({ gap: 143, toolbar: 87 });
    expect(staticInfobarBand(measured.bookmarksAndFlag, { macOS: true })).toMatchObject({ gap: 177, toolbar: 121 });
    expect(staticInfobarBand(measured.maximizedFlag, { macOS: true })).toMatchObject({ gap: 143, toolbar: 87 });
  });

  it("does not judge a zoomed page, a side panel or another platform", () => {
    expect(staticInfobarBand(geo(1470, 838, 1336, 632), { macOS: true })).toBeNull();
    expect(staticInfobarBand(geo(1470, 838, 1110, 695), { macOS: true })).toBeNull();
    expect(staticInfobarBand(measured.unsupportedFlag, { macOS: false })).toBeNull();
  });

  it("ignores a window with no size", () => {
    expect(staticInfobarBand(geo(0, 0, 1200, 707), { macOS: true })).toBeNull();
    expect(staticInfobarBand(undefined, { macOS: true })).toBeNull();
  });
});

describe("an infobar that comes or goes during the visit", () => {
  it("notes a bar that opens while the window keeps its size", () => {
    expect(infobarChanges([geo(1470, 838, 1470, 751, 0), geo(1470, 838, 1470, 695, 2400)]))
      .toEqual([{ t: 2400, change: "appeared", innerHeight: [751, 695] }]);
  });

  it("notes a bar that closes", () => {
    expect(infobarChanges([geo(1470, 838, 1470, 695, 0), geo(1470, 838, 1470, 751, 900)]))
      .toEqual([{ t: 900, change: "cleared", innerHeight: [695, 751] }]);
  });

  it("leaves the bookmarks bar, a window resize and a zoom change alone", () => {
    expect(infobarChanges([measured.plain, measured.bookmarks])).toEqual([]);
    expect(infobarChanges([geo(1200, 794, 1200, 707), geo(1200, 738, 1200, 651)])).toEqual([]);
    expect(infobarChanges([geo(1470, 838, 1470, 751, 0, 2), geo(1470, 838, 1470, 695, 10, 2.2)])).toEqual([]);
  });
});

describe("which browsers are judged", () => {
  it("judges Google Chrome and Chromium only", () => {
    expect(isChromeBrowser(CHROME)).toBe(true);
    expect(isChromeBrowser([{ brand: "Chromium", version: "158" }, { brand: "Not)A;Brand", version: "8" }])).toBe(true);
    expect(isChromeBrowser([{ brand: "Microsoft Edge", version: "158" }, { brand: "Chromium", version: "158" }])).toBe(false);
    expect(isChromeBrowser([{ brand: "Brave", version: "158" }, { brand: "Chromium", version: "158" }])).toBe(false);
    expect(isChromeBrowser(null)).toBe(false);
  });

  it("skips mobile, and judges changes but no static band away from macOS", () => {
    const samples = [measured.unsupportedFlag];
    expect(classifyInfobarBand({ samples, brands: CHROME, platform: "macOS", mobile: true }).judged).toBe(false);
    expect(classifyInfobarBand({ samples, brands: CHROME, platform: "Linux", mobile: false })).toEqual({ judged: true, band: null, changes: [] });
  });
});

describe("geometry readings", () => {
  it("skips repeats and keeps the first reading when the list is full", () => {
    const probe = { samples: [], dropped: 0 };
    pushGeometry(probe, geo(1200, 794, 1200, 707, 0));
    pushGeometry(probe, geo(1200, 794, 1200, 707, 5));
    expect(probe.samples).toHaveLength(1);
    for (let i = 1; i <= GEOMETRY_SAMPLE_LIMIT + 3; i += 1) pushGeometry(probe, geo(1200, 794, 1200, 707 - i, i));
    expect(probe.samples).toHaveLength(GEOMETRY_SAMPLE_LIMIT);
    expect(probe.samples[0].t).toBe(0);
    expect(probe.samples.at(-1).t).toBe(GEOMETRY_SAMPLE_LIMIT + 3);
    expect(probe.dropped).toBe(4);
  });
});

describe("scoring", () => {
  it("reports both findings at 0 points, low", () => {
    const reasons = reasonsFor([measured.maximizedFlag, geo(1470, 838, 1470, 751, 800), geo(1470, 838, 1470, 695, 1600)]);
    expect(reasons.map(({ id, points, severity }) => ({ id, points, severity }))).toEqual([
      { id: "infobar_band", points: 0, severity: "low" },
      { id: "infobar_appeared", points: 0, severity: "low" }
    ]);
    expect(reasons[0].data.changes.map((change) => change.change)).toEqual(["cleared", "appeared"]);
  });

  it("scores nothing for a clean Chrome, Edge, or a bar that only closes", () => {
    expect(reasonsFor([measured.maximized])).toEqual([]);
    expect(reasonsFor([measured.maximizedFlag], { brands: [{ brand: "Microsoft Edge", version: "158" }] })).toEqual([]);
    expect(reasonsFor([geo(1200, 794, 1200, 651, 0), geo(1200, 794, 1200, 707, 900)], { platform: "Windows" })).toEqual([]);
  });

  it("warns the Remote-control tells row without failing it", () => {
    const reasons = reasonsFor([measured.maximizedFlag]).map((reason) => ({ ...reason, message: "infobar" }));
    const row = buildCheckRows({ verdict: { reasons }, client: { tells: {} } }).find((item) => item.name === "Remote-control tells");
    expect(row.status).toBe("warn");
  });
});
