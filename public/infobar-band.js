// Shared by the page's geometry probe and the Worker's scoring.
// Chrome draws its infobars between the toolbar and the page. The unsupported command-line flag bar,
// the "controlled by automated test software" bar and the debugger bar each shorten the page by one bar.

// Measured on Chrome 158 for macOS: one infobar, then the tab strip and toolbar without and with the bookmarks bar.
export const INFOBAR_HEIGHT = 56;
export const MAC_TOOLBAR_HEIGHTS = Object.freeze([87, 121]);
export const TOLERANCE_PX = 2;
export const GEOMETRY_SAMPLE_LIMIT = 20;

const CHROME_BRANDS = new Set(["Google Chrome", "Chromium"]);

export function readGeometry(win, t) {
  return {
    t,
    outerWidth: win.outerWidth,
    outerHeight: win.outerHeight,
    innerWidth: win.innerWidth,
    innerHeight: win.innerHeight,
    devicePixelRatio: win.devicePixelRatio
  };
}

// Keeps the first reading and the latest ones, and skips a reading that repeats the last one.
export function pushGeometry(probe, sample) {
  const last = probe.samples[probe.samples.length - 1];
  if (last && sameGeometry(last, sample)) return;
  probe.samples.push(sample);
  if (probe.samples.length > GEOMETRY_SAMPLE_LIMIT) {
    probe.samples.splice(1, 1);
    probe.dropped += 1;
  }
}

function sameGeometry(a, b) {
  return a.outerWidth === b.outerWidth && a.outerHeight === b.outerHeight &&
    a.innerWidth === b.innerWidth && a.innerHeight === b.innerHeight && a.devicePixelRatio === b.devicePixelRatio;
}

// Google Chrome or Chromium only. Edge, Brave and Opera name themselves in the brands and draw other toolbars.
export function isChromeBrowser(brands) {
  if (!Array.isArray(brands)) return false;
  const names = brands.map((item) => String(item?.brand || "")).filter((name) => name && !/not.?a.?brand/i.test(name));
  return names.length > 0 && names.every((name) => CHROME_BRANDS.has(name)) && names.some((name) => name === "Google Chrome" || name === "Chromium");
}

const near = (value, target) => Math.abs(value - target) <= TOLERANCE_PX;

function usable(sample) {
  return Boolean(sample) && [sample.outerWidth, sample.outerHeight, sample.innerWidth, sample.innerHeight]
    .every((value) => Number.isFinite(value) && value > 0);
}

// A static band is judged on macOS only, where the toolbar heights were measured. Equal outer and inner widths
// rule out page zoom, a side panel and DevTools docked at the side.
export function staticInfobarBand(sample, { macOS }) {
  if (!macOS || !usable(sample) || sample.outerWidth !== sample.innerWidth) return null;
  const gap = sample.outerHeight - sample.innerHeight;
  const toolbar = MAC_TOOLBAR_HEIGHTS.find((height) => near(gap, height + INFOBAR_HEIGHT));
  return toolbar === undefined ? null : { gap, toolbar, infobar: INFOBAR_HEIGHT, t: sample.t };
}

// A bar that comes or goes while the window keeps its size and zoom shows as a one-infobar change in innerHeight.
export function infobarChanges(samples) {
  const changes = [];
  const list = Array.isArray(samples) ? samples.filter(usable) : [];
  for (let i = 1; i < list.length; i += 1) {
    const before = list[i - 1];
    const after = list[i];
    const sameWindow = before.outerWidth === after.outerWidth && before.outerHeight === after.outerHeight &&
      before.innerWidth === after.innerWidth && before.devicePixelRatio === after.devicePixelRatio;
    if (!sameWindow) continue;
    const shift = before.innerHeight - after.innerHeight;
    if (near(Math.abs(shift), INFOBAR_HEIGHT)) {
      changes.push({ t: after.t, change: shift > 0 ? "appeared" : "cleared", innerHeight: [before.innerHeight, after.innerHeight] });
    }
  }
  return changes;
}

export function classifyInfobarBand({ samples, brands, platform, mobile }) {
  if (mobile === true || !isChromeBrowser(brands)) return { judged: false, band: null, changes: [] };
  const list = Array.isArray(samples) ? samples : [];
  const macOS = platform === "macOS";
  return {
    judged: true,
    band: staticInfobarBand(list[0], { macOS }),
    changes: infobarChanges(list)
  };
}
