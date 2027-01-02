import { expect, test } from "@playwright/test";
import { stubSharedCards } from "./support/cards.js";

// The page elements a browser agent's extension adds while it works in a tab. The agent is
// simulated by appending an element with one of the fixed ids.
test.beforeEach(async ({ page }) => stubSharedCards(page));

const isReport = (res) => res.request().method() === "POST" && res.url().endsWith("/api/report");
const markerReasons = (body) => body.verdict.reasons.filter((reason) => reason.id === "agent_page_markers");

test("a clean page reports no agent markers", async ({ page }) => {
  const response = page.waitForResponse(isReport);
  await page.goto("/");
  const body = await (await response).json();
  expect(body.client.tells.agentMarkers).toEqual({ scanned: true, found: [], shadowHosts: 0 });
  expect(markerReasons(body)).toEqual([]);
});

test("a marker that was added and removed before scoring still decides the verdict", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;

  await page.evaluate(() => {
    const element = document.createElement("div");
    element.id = "claude-agent-stop-button";
    document.body.append(element);
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => document.getElementById("claude-agent-stop-button").remove());

  const second = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await second).json();
  expect(markerReasons(body)).toHaveLength(1);
  expect(body.verdict.classification).toBe("likely_bot");
  expect(body.client.tells.agentMarkers.found).toEqual(["claude-agent-stop-button"]);
});

test("the static indicator shown in tabs that are not controlled does not score", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;
  await page.evaluate(() => {
    const element = document.createElement("div");
    element.id = "claude-static-indicator-container";
    document.body.append(element);
  });
  await page.waitForTimeout(100);
  const second = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await second).json();
  expect(markerReasons(body)).toEqual([]);
  expect(body.client.tells.agentMarkers.found).toEqual([]);
});

test("a shadow host like the extension's working indicator decides the verdict, near misses do not", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;

  await page.evaluate(() => {
    // Near misses: custom tag, id, class and style hosts of ordinary extensions, each with display contents.
    for (const make of [
      () => document.createElement("grammar-helper"),
      () => Object.assign(document.createElement("div"), { id: "pw-manager" }),
      () => Object.assign(document.createElement("div"), { className: "translator" }),
      () => { const el = document.createElement("div"); el.setAttribute("style", "display:contents"); return el; }
    ]) {
      const el = make();
      el.attachShadow({ mode: "closed" }).innerHTML = "<style>:host{display:contents}</style><b></b>";
      document.body.append(el);
    }
  });
  await page.waitForTimeout(300);
  const quiet = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const quietBody = await (await quiet).json();
  expect(quietBody.client.tells.agentMarkers.shadowHosts).toBe(0);
  expect(markerReasons(quietBody)).toEqual([]);

  await page.evaluate(() => {
    const host = document.createElement("div");
    host.attachShadow({ mode: "closed" }).innerHTML = "<style>:host{display:contents}</style><b></b>";
    document.body.append(host);
  });
  await page.waitForTimeout(300);
  const hit = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await hit).json();
  expect(body.client.tells.agentMarkers.shadowHosts).toBe(1);
  expect(markerReasons(body)).toHaveLength(1);
  expect(body.verdict.classification).toBe("likely_bot");
});

for (const [when, early] of [["added after load", false], ["already there at boot", true]]) {
  test(`the Muse overlay host ${when} decides the verdict`, async ({ page }) => {
    const add = () => {
      const host = document.createElement("czxej-jgewjs");
      for (const [name, value] of [["all", "initial"], ["position", "fixed"], ["inset", "0"], ["width", "auto"], ["height", "auto"], ["margin", "0"], ["padding", "0"], ["z-index", "2147483647"], ["display", "block"], ["pointer-events", "none"]]) {
        host.style.setProperty(name, value, "important");
      }
      host.setAttribute("popover", "manual");
      host.attachShadow({ mode: "closed" });
      document.documentElement.append(host);
    };
    if (early) {
      await page.addInitScript(`document.addEventListener("readystatechange", () => (${add})(), { once: true })`);
    }
    const first = page.waitForResponse(isReport);
    await page.goto("/");
    let body = await (await first).json();
    if (!early) {
      await page.evaluate(add);
      const second = page.waitForResponse(isReport);
      await page.locator("#runBtn").click();
      body = await (await second).json();
    }
    expect(body.client.tells.agentMarkers.found).toEqual(["muse-overlay-host"]);
    expect(markerReasons(body)).toHaveLength(1);
    expect(body.verdict.classification).toBe("likely_bot");
    expect(body.verdict.one_line).toMatch(/^This is a bot \(Muse\): /);
    await expect(page.locator("#verdictWord")).toHaveText("This is a bot (Muse)");
  });
}

test("another extension's small widget with the same tag shape does not score", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;
  await page.evaluate(() => {
    for (const tag of ["modal-dialog", "float-button"]) {
      const widget = document.createElement(tag);
      for (const [name, value] of [["position", "fixed"], ["right", "0"], ["bottom", "0"], ["width", "40px"], ["height", "40px"], ["z-index", "2147483647"]]) {
        widget.style.setProperty(name, value, "important");
      }
      widget.setAttribute("popover", "manual");
      widget.attachShadow({ mode: "closed" });
      document.documentElement.append(widget);
    }
  });
  const second = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await second).json();
  expect(body.client.tells.agentMarkers.found).toEqual([]);
  expect(markerReasons(body)).toEqual([]);
});
