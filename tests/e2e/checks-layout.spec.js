import { expect, test } from "@playwright/test";
import { stubSharedCards } from "./support/cards.js";

const STATUS_LABELS = ["Pass", "Warning", "Fail", "Not available"];
const GROUP_TITLES = ["Automation flags", "Behavior", "Fingerprint consistency"];
const RAW_API = /navigator\.|window\.|document\.|performance\.|Function\.|isTrusted|\.prototype|webdriver:/;

// cards.css is stubbed (support/cards.js); the one test that needs a variant's fill sets it itself.
test.beforeEach(async ({ page }) => stubSharedCards(page));

// WCAG contrast of each element's text colour against the first opaque background behind it.
function contrastOf(selectors) {
  const parse = (color) => {
    const parts = color.match(/[\d.]+/g).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
  };
  const lum = ({ r, g, b }) => [r, g, b]
    .map((c) => c / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const background = (el) => {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color.a > 0) layers.push(color);
      if (color.a >= 0.99) break;
    }
    return layers.reverse().reduce((under, top) => over(top, under), { r: 255, g: 255, b: 255, a: 1 });
  };
  return selectors.flatMap((selector) => [...document.querySelectorAll(selector)]
    .filter((el) => el.getClientRects().length)
    .map((el) => {
      const bg = background(el);
      const fg = over(parse(getComputedStyle(el).color), bg);
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
      return { selector, text: el.textContent.trim().slice(0, 40), ratio: (hi + 0.05) / (lo + 0.05) };
    }));
}

for (const colorScheme of ["dark", "light"]) {
  for (const width of [320, 375, 390, 1280]) {
    test.describe(`checks list at ${width}px, ${colorScheme} theme`, () => {
      test.use({ viewport: { width, height: 800 }, colorScheme });

      test("shows a status icon and word, a plain summary and an observed value for every check without overflowing", async ({ page }) => {
        await page.goto("/");
        const items = page.locator("#checks .check-item");
        await expect(items.first()).toBeAttached({ timeout: 20_000 });
        expect(await items.count()).toBeGreaterThanOrEqual(12);

        const list = await page.locator("#checks").evaluate((section) => {
          const viewport = document.documentElement.clientWidth;
          return {
            pageOverflow: document.documentElement.scrollWidth - viewport,
            outside: [...section.querySelectorAll("*")].filter((node) => node.getBoundingClientRect().right > viewport + 0.5).length,
            icons: [...section.querySelectorAll(".check-item .check-icon")].map((icon) => icon.getAttribute("aria-hidden")),
            words: [...section.querySelectorAll(".check-item .check-state")].map((node) => node.textContent.trim()),
            summaries: [...section.querySelectorAll(".check-item .check-summary")].map((node) => node.textContent.trim()),
            observed: [...section.querySelectorAll(".check-item .check-detail code")].map((node) => node.textContent.trim()),
            groups: [...section.querySelectorAll(".check-group h3")].map((node) => node.textContent.trim()),
            groupCardVariants: [...section.querySelectorAll(".check-group")].map((node) => node.className),
            rowStyles: [...section.querySelectorAll(".check-item")].map((node) => {
              const style = getComputedStyle(node);
              return { className: node.className, background: style.backgroundColor, borders: [style.borderTopStyle, style.borderLeftStyle, style.borderRightStyle] };
            })
          };
        });

        expect(list.pageOverflow).toBeLessThanOrEqual(0);
        expect(list.outside).toBe(0);
        expect(list.icons.length).toBe(await items.count());
        expect(list.icons.every((hidden) => hidden === "true")).toBe(true);
        expect(list.words.length).toBe(await items.count());
        for (const word of list.words) expect(STATUS_LABELS).toContain(word);
        for (const summary of list.summaries) {
          expect(summary, summary).toMatch(/^[A-Z0-9]/);
          expect(summary, summary).not.toMatch(RAW_API);
        }
        expect(list.groups).toEqual(GROUP_TITLES);
        expect(list.observed.join(" ")).toMatch(/webdriver: (true|false|absent)/);
        // Rows are plain list rows: no status class, no fill, a hairline below and nothing else.
        for (const row of list.rowStyles) {
          expect(row.className).toBe("check-item");
          expect(row.background).toBe("rgba(0, 0, 0, 0)");
          expect(row.borders).toEqual(["none", "none", "none"]);
        }
        // Adjacent group cards never share a variant.
        const variants = list.groupCardVariants.map((className) => className.match(/card-[a-z]+/)?.[0]);
        for (let i = 1; i < variants.length; i++) expect(variants[i]).not.toBe(variants[i - 1]);
      });

      test("hero verdict lines link to their group and read as 'Group: plain sentence'", async ({ page }) => {
        await page.goto("/");
        const lines = page.locator("#verdictGroups .verdict-line");
        await expect(lines).toHaveCount(3, { timeout: 20_000 });
        const texts = await lines.evaluateAll((links) => links.map((link) => link.querySelector(".verdict-line-text").textContent.replace(/\s+/g, " ").trim()));
        GROUP_TITLES.forEach((title, i) => {
          expect(texts[i].startsWith(`${title}: `), texts[i]).toBe(true);
          expect(texts[i], texts[i]).not.toMatch(RAW_API);
        });
        for (const href of await lines.evaluateAll((links) => links.map((link) => link.getAttribute("href")))) {
          await expect(page.locator(href)).toBeAttached();
        }
      });

      test("the verdict word and score are visible, with one Verdict label and no risk line", async ({ page }) => {
        await page.goto("/");
        await expect(page.locator("#verdictWord")).not.toHaveText("In progress", { timeout: 20_000 });
        await expect(page.locator("#verdictScore")).toHaveText(/^\d+$/);
        await expect(page.locator(".eyebrow:text-is('Verdict')")).toHaveCount(0);
        await expect(page.locator(".label:text-is('Verdict')")).toHaveCount(1);
        await expect(page.locator("main")).not.toContainText(/Risk:/i);
      });

      test("verdict, status words, icons and links meet WCAG AA", async ({ page }) => {
        await page.goto("/");
        await expect(page.locator("#checks .check-item").first()).toBeAttached({ timeout: 20_000 });
        await expect(page.locator("#verdictWord")).not.toHaveText("In progress", { timeout: 20_000 });
        const text = await page.evaluate(contrastOf, ["#verdictWord", ".check-state", ".check-summary", ".verdict-line-sentence", ".status-link"]);
        const icons = await page.evaluate(contrastOf, [".check-icon"]);
        expect(text.length).toBeGreaterThan(20);
        for (const item of text) expect(item.ratio, `${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(4.5);
        for (const item of icons) expect(item.ratio, `${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(3);
      });

      test("every warn colour in use reads at AA, whatever the current verdict", async ({ page }) => {
        await page.goto("/");
        await expect(page.locator("#verdictWord")).not.toHaveText("In progress", { timeout: 20_000 });
        // Force the medium-risk headline and a warn icon and word, so both themes check them on every run.
        await page.evaluate(() => {
          document.querySelector("#verdictWord").dataset.risk = "medium";
          for (const el of document.querySelectorAll("#checks .check-state, #checks .check-icon")) el.className = el.className.replace(/check-(pass|fail|na)\b/, "check-warn");
        });
        const text = await page.evaluate(contrastOf, ["#verdictWord", "#checks .check-state"]);
        for (const item of text) expect(item.ratio, `${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(4.5);
      });

      test("text inside a dispatch card stays legible", async ({ page }) => {
        // cards.css paints .card-dispatch near-black with cream ink in both themes; stand in for
        // those two properties only (the rest of the card comes from the page's own tokens).
        await page.addInitScript(() => {
          document.addEventListener("DOMContentLoaded", () => {
            const style = document.createElement("style");
            style.textContent = ".card-dispatch { background: #1E2117; color: #FFF6E0; }";
            document.head.append(style);
          });
        });
        await page.goto("/");
        await expect(page.locator("#checks .check-item").first()).toBeAttached({ timeout: 20_000 });
        await page.evaluate(() => document.querySelectorAll(".card-dispatch details, details.card-dispatch").forEach((node) => { node.open = true; }));
        const text = await page.evaluate(contrastOf, [".card-dispatch summary span", ".card-dispatch summary small", ".card-dispatch .kv > div", ".card-dispatch label"]);
        expect(text.length).toBeGreaterThan(5);
        for (const item of text) expect(item.ratio, `${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(4.5);
      });

      test("text inside a paper card stays legible", async ({ page }) => {
        // cards.css paints the paper card cream with near-black ink in both themes; stand in for
        // those two properties only (the rest of the card comes from the page's own tokens). The
        // contribute heading is an h3, whose --ink-soft must come from the paper card's light
        // token set, not the dark page's pale one.
        await page.addInitScript(() => {
          document.addEventListener("DOMContentLoaded", () => {
            const style = document.createElement("style");
            style.textContent = ".card-paper { background: #FFF6E0; color: #1E2117; }";
            document.head.append(style);
          });
        });
        await page.goto("/checks/");
        const text = await page.evaluate(contrastOf, [".card-paper h2", ".card-paper h3", ".card-paper p", ".card-paper a"]);
        expect(text.length).toBeGreaterThan(5);
        expect(text.some((item) => item.text.startsWith("Think the test is wrong"))).toBe(true);
        for (const item of text) expect(item.ratio, `${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(4.5);
      });
    });
  }
}

test.describe("verdict card when a run cannot be scored", () => {
  const failScoring = (page) => page.route("**/api/report", (route) => route.abort());

  test("says the run was not scored, with no score or marker, when the first run fails", async ({ page }) => {
    await failScoring(page);
    await page.goto("/");
    await expect(page.locator("#verdictWord")).toHaveText("Not scored", { timeout: 20_000 });
    await expect(page.locator("#verdictScore")).toHaveText("–");
    await expect(page.locator("#verdictMarker")).toBeHidden();
    await expect(page.locator("#verdictGroups")).toHaveText("The inspection could not be scored. Run it again.");
  });

  test("keeps the last scored verdict, matching the checks list, when a later run fails", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#verdictWord")).not.toHaveText("In progress", { timeout: 20_000 });
    const word = await page.locator("#verdictWord").textContent();
    const score = await page.locator("#verdictScore").textContent();
    await failScoring(page);
    await page.locator("#runBtn").click();
    await expect(page.locator("#status")).toContainText("Run the inspection again.", { timeout: 20_000 });
    await expect(page.locator("#runBtn")).toBeEnabled();
    await expect(page.locator("#verdictWord")).toHaveText(word);
    await expect(page.locator("#verdictScore")).toHaveText(score);
    await expect(page.locator("#verdictGroups .verdict-line")).toHaveCount(3);
  });
});

test.describe("independent panel controls", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  const diagnosticPanels = [
    "#panel-top-signals",
    "#panel-runtime",
    "#panel-server-ip",
    "#panel-browser",
    "#panel-behaviour",
    "#panel-webrtc",
    "#panel-consistency",
    "#panel-network",
    "#panel-surfaces",
    "#panel-media",
    "#panel-memory",
    "#panel-sensors",
    "#panel-resources",
    "#panel-extensions",
    "#panel-voices"
  ];

  test("Interaction Test toggles independently", async ({ page }) => {
    const challenge = page.locator("#panel-challenge");

    // Capture the initial states of all diagnostic panels.
    const initialStates = await Promise.all(
      diagnosticPanels.map((selector) =>
        page.locator(selector).evaluate((panel) => panel.open)
      )
    );

    // Interaction Test starts open, so the test is reachable without opening a panel (#124).
    await expect(challenge).toHaveAttribute("open", "");

    // Close Interaction Test.
    await challenge.locator("summary").click();
    await expect(challenge).not.toHaveAttribute("open", "");

    // Diagnostic panels should retain their initial states.
    const statesAfterOpening = await Promise.all(
      diagnosticPanels.map((selector) =>
        page.locator(selector).evaluate((panel) => panel.open)
      )
    );

    expect(statesAfterOpening).toEqual(initialStates);

    // Open Interaction Test again.
    await challenge.locator("summary").click();
    await expect(challenge).toHaveAttribute("open", "");

    // Diagnostic panels should still retain their initial states.
    const statesAfterClosing = await Promise.all(
      diagnosticPanels.map((selector) =>
        page.locator(selector).evaluate((panel) => panel.open)
      )
    );

    expect(statesAfterClosing).toEqual(initialStates);
  });

  test("Expand all and Collapse all affect only diagnostic panels", async ({ page }) => {
    const challenge = page.locator("#panel-challenge");

    // Interaction Test starts open; make sure it is open before collapsing the rest.
    if (!(await challenge.evaluate((panel) => panel.open))) await challenge.locator("summary").click();
    await expect(challenge).toHaveAttribute("open", "");

    // Collapse all diagnostic panels.
    await page.locator("#collapseAllBtn").click();

    for (const selector of diagnosticPanels) {
      await expect(page.locator(selector)).not.toHaveAttribute("open", "");
    }

    // Interaction Test should remain open.
    await expect(challenge).toHaveAttribute("open", "");

    // Expand all diagnostic panels.
    await page.locator("#expandAllBtn").click();

    for (const selector of diagnosticPanels) {
      await expect(page.locator(selector)).toHaveAttribute("open", "");
    }

    // Interaction Test should still remain open.
    await expect(challenge).toHaveAttribute("open", "");
  });

  test("bulk buttons reflect diagnostic panel states", async ({ page }) => {
    const expandAll = page.locator("#expandAllBtn");
    const collapseAll = page.locator("#collapseAllBtn");

    // Initial state: some diagnostic panels are open and others are closed.
    await expect(expandAll).toBeEnabled();
    await expect(collapseAll).toBeEnabled();

    // Collapse all diagnostic panels.
    await collapseAll.click();

    await expect(collapseAll).toBeDisabled();
    await expect(expandAll).toBeEnabled();

    // Manually open one diagnostic panel.
    await page.locator("#panel-runtime summary").click();

    // Both buttons should now be enabled.
    await expect(expandAll).toBeEnabled();
    await expect(collapseAll).toBeEnabled();

    // Expand all diagnostic panels.
    await expandAll.click();

    await expect(expandAll).toBeDisabled();
    await expect(collapseAll).toBeEnabled();
  });

  test("a bulk button that becomes disabled stays live so the cursor updates in place", async ({ page }) => {
    const collapseAll = page.locator("#collapseAllBtn");

    // Click with the pointer resting on the button, so it disables under the pointer.
    await collapseAll.hover();
    await collapseAll.click();

    // aria-disabled, not the disabled property: a natively disabled button stops
    // receiving pointer events, so the browser keeps the old hand cursor until the
    // pointer moves.
    await expect(collapseAll).toHaveAttribute("aria-disabled", "true");
    await expect(collapseAll).not.toHaveAttribute("disabled", /.*/);
    await expect(collapseAll).toBeDisabled();
    expect(await collapseAll.evaluate((el) => getComputedStyle(el).cursor)).toBe("not-allowed");

    // A click that reaches the disabled button does nothing.
    await collapseAll.dispatchEvent("click");
    for (const selector of diagnosticPanels) {
      await expect(page.locator(selector)).not.toHaveAttribute("open", "");
    }
    await expect(collapseAll).toHaveAttribute("aria-disabled", "true");

    // The other button is enabled again and shows the pointer cursor.
    const expandAll = page.locator("#expandAllBtn");
    await expect(expandAll).toHaveAttribute("aria-disabled", "false");
    expect(await expandAll.evaluate((el) => getComputedStyle(el).cursor)).not.toBe("not-allowed");
  });
});

for (const colorScheme of ["dark", "light"]) {
  for (const width of [320, 390, 768, 1280, 1440]) {
    test.describe(`verdict explanation layout at ${width}px, ${colorScheme} theme`, () => {
      test.use({ viewport: { width, height: 800 }, colorScheme });

      test("disclosure is collapsed by default, fits without overflow, and meets WCAG AA when expanded", async ({ page }) => {
        await page.route("**/api/report", async (route) => {
          const response = await route.fetch();
          const report = await response.json();
          await route.fulfill({
            status: response.status(),
            contentType: "application/json",
            body: JSON.stringify({
              ...report,
              verdict: {
                ...report.verdict,
                score: 55,
                classification: "suspicious",
                risk: "medium",
                one_line: 'Hard to tell: 55/100, 3 signals flagged, led by "Proxy address"; 2 of 3 evidence checks ran (not run: Cloudflare bot score).',
                classification_rule: "score",
                category_caps: [{ category: "network", raw_points: 65, cap: 45 }],
                coverage: { level: "medium", checked: ["ip_intelligence", "webrtc"], unchecked: ["managed_bot_score"] },
                reasons: [
                  { id: "ip_proxy", severity: "high", points: 35, message: "Proxy detected" },
                  { id: "ip_vpn", severity: "high", points: 30, message: "VPN detected" },
                  { id: "do_not_track_on", severity: "low", points: 0, message: "Do Not Track is on" }
                ]
              }
            })
          });
        });

        await page.goto("/");
        const details = page.locator("#verdictExplain");
        await expect(details).toBeVisible({ timeout: 20_000 });
        await expect(details).not.toHaveAttribute("open", "");

        await details.locator("summary").click();
        await expect(details).toHaveAttribute("open", "");

        const layout = await page.evaluate(() => {
          const viewport = document.documentElement.clientWidth;
          const summaryRect = document.querySelector("#verdictExplain summary").getBoundingClientRect();
          return {
            pageOverflow: document.documentElement.scrollWidth - viewport,
            summaryHeight: summaryRect.height
          };
        });
        expect(layout.pageOverflow).toBeLessThanOrEqual(0);
        expect(layout.summaryHeight).toBeGreaterThanOrEqual(44);

        const contrast = await page.evaluate(contrastOf, [
          "#verdictExplain summary",
          "#verdictExplain .verdict-math dt",
          "#verdictExplain .verdict-math dd",
          "#verdictExplain .verdict-explain-line",
          "#verdictExplain .verdict-explain-link a"
        ]);
        expect(contrast.length).toBeGreaterThanOrEqual(5);
        for (const item of contrast) {
          expect(item.ratio, `${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(4.5);
        }
      });
    });
  }
}

test.describe("verdict explanation behavior", () => {
  async function routeVerdict(page, makeVerdict) {
    let call = 0;
    let base = null;
    await page.route("**/api/report", async (route) => {
      call += 1;
      const posted = route.request().postDataJSON();
      if (!base) {
        const res = await route.fetch();
        base = await res.json();
      }
      const next = structuredClone(base);
      next.verdict = makeVerdict(next.verdict, call, posted);
      if (posted?.interaction) next.client = { ...next.client, interaction: posted.interaction };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(next) });
    });
  }

  test("stays hidden when pending or unscored, and keeps last explanation when a later run fails", async ({ page }) => {
    await page.route("**/api/report", (route) => route.abort());
    await page.goto("/");
    await expect(page.locator("#verdictWord")).toHaveText("Not scored", { timeout: 20_000 });
    await expect(page.locator("#verdictExplain")).toBeHidden();

    // Now test keeping last scored explanation on later failure.
    await page.unroute("**/api/report");
    await routeVerdict(page, () => ({
      score: 100,
      classification: "likely_human",
      risk: "low",
      one_line: "Looks human: 100/100, no signals flagged by the checks that ran; 0 of 0 evidence checks ran.",
      classification_rule: "score",
      reasons: []
    }));
    await page.goto("/");
    await expect(page.locator("#verdictExplain")).toBeVisible({ timeout: 20_000 });
    await page.locator("#verdictExplain summary").click();
    await expect(page.locator("#verdictExplainBody")).toContainText("Final score100 / 100");

    await page.unroute("**/api/report");
    await page.route("**/api/report", (route) => route.abort());
    await page.locator("#runBtn").click();
    await expect(page.locator("#status")).toContainText("Run the inspection again.", { timeout: 20_000 });
    await expect(page.locator("#verdictExplain")).toBeVisible();
    await expect(page.locator("#verdictExplainBody")).toContainText("Final score100 / 100");
  });

  test("explains category caps, zero-point findings, clamping, overrides, and omits unreconciled math", async ({ page }) => {
    await routeVerdict(page, (_v, call) => {
      if (call === 1) {
        return {
          score: 30,
          classification: "likely_bot",
          risk: "high",
          one_line: 'This is a bot: 30/100, 4 signals flagged, led by "Tor exit address"; 1 of 3 evidence checks ran (not run: WebRTC, pointer and key input).',
          classification_rule: "decisive:navigator_webdriver",
          category_caps: [{ category: "network", raw_points: 80, cap: 45 }],
          coverage: { level: "low", checked: ["ip_intelligence"], unchecked: ["webrtc", "behavior"] },
          reasons: [
            { id: "ip_tor", severity: "high", points: 45, message: "Tor" },
            { id: "ip_proxy", severity: "high", points: 35, message: "Proxy" },
            { id: "navigator_webdriver", severity: "high", points: 25, message: "WebDriver" },
            { id: "do_not_track_on", severity: "low", points: 0, message: "DNT" }
          ]
        };
      }
      if (call === 2) {
        // High-severity cap with score >= 75 and clamping check omitted; plus missing coverage.
        return {
          score: 80,
          classification: "suspicious",
          risk: "medium",
          one_line: 'Hard to tell: 80/100, 1 signal flagged, led by "IPQS fraud score high"; 0 of 0 evidence checks ran.',
          classification_rule: "high_severity_cap",
          reasons: [{ id: "ipqs_high_fraud_score", severity: "high", points: 20, message: "Fraud" }]
        };
      }
      // Call 3: unreconciled math (points sum doesn't match score) -> omit numerical breakdown.
      return {
        score: 40,
        classification: "likely_bot",
        risk: "high",
        one_line: 'Looks like a bot: 40/100, 1 signal flagged, led by "Proxy address"; 0 of 0 evidence checks ran.',
        classification_rule: "score",
        reasons: [{ id: "ip_proxy", severity: "high", points: 35, message: "Proxy" }]
      };
    });

    await page.goto("/");
    const details = page.locator("#verdictExplain");
    await expect(details).toBeVisible({ timeout: 20_000 });
    await details.locator("summary").click();
    await expect(details).toContainText("Network cap (45 max)");
    await expect(details).toContainText("+35");
    await expect(details).toContainText("1 informational finding (0 points) did not affect the score.");
    await expect(details).toContainText("This is a bot, because a decisive automation marker fired: WebDriver detected.");
    await expect(page.locator("#verdictWord")).toHaveText("This is a bot");
    await expect(details).toContainText("Evidence coverage: 1 of 3 evidence checks ran (low). Not run: WebRTC, pointer and key input.");
    await expect(details.locator('a[href="/methodology/"]')).toHaveText("How Tells scores");

    // Rerun -> call 2: high_severity_cap, no coverage.
    await page.locator("#runBtn").click();
    await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 20_000 });
    await expect(details).toContainText("Capped at Hard to tell because at least one high-severity finding fired.");
    await expect(details).not.toContainText("Evidence coverage:");

    // Rerun -> call 3: unreconciled math omitted.
    await page.locator("#runBtn").click();
    await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 20_000 });
    await expect(details.locator(".verdict-math")).toHaveCount(0);
    await expect(page.locator("#verdictWord")).toHaveText("Looks like a bot");
    await expect(details).toContainText("Classified from the 0–100 score.");
  });

  test("supports keyboard activation, updates on interaction test, and leaves JSON export unchanged", async ({ page }) => {
    await routeVerdict(page, (_v, _call, posted) => {
      const done = posted?.interaction?.task?.completed === true;
      return done
        ? {
            score: 95,
            classification: "likely_human",
            risk: "low",
            one_line: 'Looks human: 95/100, 1 signal flagged, led by "Language region does not match the IP country"; 0 of 0 evidence checks ran.',
            classification_rule: "score",
            reasons: [{ id: "locale_country_mismatch", severity: "low", points: 5, message: "Locale region mismatch" }]
          }
        : {
            score: 100,
            classification: "likely_human",
            risk: "low",
            one_line: "Looks human: 100/100, no signals flagged by the checks that ran; 0 of 0 evidence checks ran.",
            classification_rule: "score",
            reasons: []
          };
    });

    await page.goto("/");
    const summary = page.locator("#verdictExplain summary");
    await summary.waitFor({ state: "visible", timeout: 20_000 });

    await summary.focus();
    expect(await summary.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    await page.keyboard.press("Enter");
    await expect(page.locator("#verdictExplain")).toHaveAttribute("open", "");
    await expect(page.locator("#verdictExplainBody")).toContainText("Final score100 / 100");
    await page.keyboard.press("Space");
    await expect(page.locator("#verdictExplain")).not.toHaveAttribute("open", "");

    // Complete interaction test and verify explanation updates.
    await page.locator('[data-tells-target="start"]').click();
    const input = page.locator('[data-tells-target="phrase"]');
    await input.fill("tells check 42");
    await page.locator('[data-tells-target="submit"]').click();
    await expect(page.locator("#challengeStatus")).toContainText("Interaction test complete. The verdict is shown above.", { timeout: 20_000 });
    await expect(page.locator("#verdictExplainBody")).toContainText("Final score95 / 100");

    // Expanding/collapsing the explanation leaves the JSON export output unchanged.
    const rawAfterInteraction = await page.locator("#jsonOut").textContent();
    await summary.click();
    await expect(page.locator("#verdictExplain")).toHaveAttribute("open", "");
    expect(await page.locator("#jsonOut").textContent()).toBe(rawAfterInteraction);
  });
});

for (const colorScheme of ["dark", "light"]) {
  for (const width of [320, 390, 768, 1280, 1440]) {
    test.describe(`check status filters layout at ${width}px, ${colorScheme} theme`, () => {
      test.use({ viewport: { width, height: 800 }, colorScheme });

      test("filter buttons fit without overflow, meet touch size, and pass WCAG AA", async ({ page }) => {
        await page.goto("/");
        const buttons = page.locator("#checksFilters .check-filter");
        await expect(buttons).toHaveCount(5);
        await expect(buttons.first()).toBeEnabled({ timeout: 20_000 });

        const metrics = await page.evaluate(() => {
          const viewport = document.documentElement.clientWidth;
          const filters = [...document.querySelectorAll("#checksFilters .check-filter")];
          return {
            pageOverflow: document.documentElement.scrollWidth - viewport,
            buttons: filters.map((btn) => {
              const rect = btn.getBoundingClientRect();
              return {
                label: btn.dataset.statusFilter,
                height: rect.height,
                right: rect.right,
                exceedsViewport: rect.right > viewport + 0.5
              };
            })
          };
        });

        expect(metrics.pageOverflow).toBeLessThanOrEqual(0);
        for (const btn of metrics.buttons) {
          expect(btn.height, btn.label).toBeGreaterThanOrEqual(44);
          expect(btn.exceedsViewport, btn.label).toBe(false);
        }

        // Check WCAG AA contrast in both default (All) and another selected filter state.
        for (const filter of ["all", "fail", "na"]) {
          await page.locator(`#checksFilters [data-status-filter="${filter}"]`).click();
          const textContrast = await page.evaluate(contrastOf, [
            "#checksFilters .check-filter",
            "#checksFilters .check-filter-count"
          ]);
          const iconContrast = await page.evaluate(contrastOf, ["#checksFilters .check-filter .check-icon"]);
          for (const item of textContrast) {
            expect(item.ratio, `${filter} ${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(4.5);
          }
          for (const item of iconContrast) {
            expect(item.ratio, `${filter} ${item.selector} "${item.text}"`).toBeGreaterThanOrEqual(3);
          }
        }
      });
    });
  }
}

test.describe("check status filters", () => {
  const STATUS_FILTERS = [
    { key: "pass", word: "Pass" },
    { key: "warn", word: "Warning" },
    { key: "fail", word: "Fail" },
    { key: "na", word: "Not available" }
  ];

  async function routeReport(page, transform) {
    let callCount = 0;
    let baseReport = null;
    await page.route("**/api/report", async (route) => {
      callCount += 1;
      const postedClient = route.request().postDataJSON();
      if (!baseReport) {
        const response = await route.fetch();
        baseReport = normalizeBaseReport(await response.json());
      }
      const updated = transform(structuredClone(baseReport), callCount, postedClient) || structuredClone(baseReport);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(updated)
      });
    });
  }

  function normalizeBaseReport(report) {
    return {
      ...report,
      client: {
        ...report.client,
        behavior: { ...report.client?.behavior, score: 100 },
        workers: { webWorker: null, iframe: null, serviceWorker: null }
      },
      verdict: {
        ...report.verdict,
        reasons: []
      }
    };
  }

  function makeDeterministicReport(report, { warnReasons = [], failReasons = [] } = {}) {
    return {
      ...report,
      verdict: {
        ...report.verdict,
        reasons: [...warnReasons, ...failReasons]
      }
    };
  }

  test("shows all checks by default with accurate counts and filters by every status", async ({ page }) => {
    await routeReport(page, (report) =>
      makeDeterministicReport(report, {
        warnReasons: [{ id: "webgl_missing", severity: "medium", points: 5, message: "WebGL missing" }],
        failReasons: [{ id: "navigator_webdriver", severity: "high", points: 35, message: "WebDriver present" }]
      })
    );

    await page.goto("/");
    const allBtn = page.locator('#checksFilters [data-status-filter="all"]');
    await expect(allBtn).toBeEnabled({ timeout: 20_000 });
    await expect(allBtn).toHaveAttribute("aria-pressed", "true");

    const allItems = page.locator("#checks .check-item");
    const totalCount = await allItems.count();
    expect(totalCount).toBeGreaterThanOrEqual(12);
    await expect(allBtn.locator("[data-filter-count]")).toHaveText(String(totalCount));

    const expectedCounts = {};
    for (const { key, word } of STATUS_FILTERS) {
      const matching = await page.locator("#checks .check-item .check-state").evaluateAll(
        (nodes, target) => nodes.filter((n) => n.textContent.trim() === target).length,
        word
      );
      expectedCounts[key] = matching;
      await expect(page.locator(`#checksFilters [data-status-filter="${key}"] [data-filter-count]`)).toHaveText(String(matching));
      expect(matching, `expected >= 1 ${word} check in fixture`).toBeGreaterThanOrEqual(1);
    }
    expect(expectedCounts.pass + expectedCounts.warn + expectedCounts.fail + expectedCounts.na).toBe(totalCount);

    for (const { key, word } of STATUS_FILTERS) {
      const btn = page.locator(`#checksFilters [data-status-filter="${key}"]`);
      await btn.click();
      await expect(btn).toHaveAttribute("aria-pressed", "true");
      await expect(allBtn).toHaveAttribute("aria-pressed", "false");
      await expect(allItems).toHaveCount(expectedCounts[key]);

      const renderedWords = await page.locator("#checks .check-item .check-state").allTextContents();
      expect(renderedWords.every((w) => w.trim() === word)).toBe(true);
      await expect(page.locator("#checksFilterStatus")).toContainText(String(expectedCounts[key]));
    }

    // Reset back to All.
    await allBtn.click();
    await expect(allBtn).toHaveAttribute("aria-pressed", "true");
    await expect(allItems).toHaveCount(totalCount);
    await expect(page.locator("#checksFilterStatus")).toHaveText(`Showing all ${totalCount} checks.`);
  });

  test("shows zero-match empty state, empty-group notes, and resets cleanly", async ({ page }) => {
    await routeReport(page, (report) =>
      makeDeterministicReport(report, {
        failReasons: [{ id: "navigator_webdriver", severity: "high", points: 35, message: "WebDriver present" }]
      })
    );

    await page.goto("/");
    const warnBtn = page.locator('#checksFilters [data-status-filter="warn"]');
    await expect(warnBtn).toBeEnabled({ timeout: 20_000 });
    await expect(warnBtn.locator("[data-filter-count]")).toHaveText("0");

    await warnBtn.click();
    await expect(warnBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#checks .check-item")).toHaveCount(0);
    await expect(page.locator(".check-empty-state")).toBeVisible();
    await expect(page.locator(".check-empty-state")).toContainText("No checks match the Warning filter.");

    // All three group headings and anchors remain attached with empty-group explanations.
    for (const group of ["automation", "behavior", "fingerprint"]) {
      await expect(page.locator(`#checks-${group}`)).toBeAttached();
      await expect(page.locator(`#checks-${group} .check-group-empty`)).toContainText("No warning checks in this group.");
    }

    await page.locator("[data-filter-reset]").click();
    const allBtn = page.locator('#checksFilters [data-status-filter="all"]');
    await expect(allBtn).toHaveAttribute("aria-pressed", "true");
    await expect(allBtn).toBeFocused();
    await expect(page.locator(".check-empty-state")).toHaveCount(0);
    expect(await page.locator("#checks .check-item").count()).toBeGreaterThanOrEqual(12);
  });

  test("recalculates counts on inspection rerun while preserving selected filter", async ({ page }) => {
    await routeReport(page, (report, call) => {
      if (call === 1) {
        return makeDeterministicReport(report, {
          warnReasons: [{ id: "webgl_missing", severity: "medium", points: 5, message: "WebGL missing" }],
          failReasons: [{ id: "navigator_webdriver", severity: "high", points: 35, message: "WebDriver present" }]
        });
      }
      // Second run: add an extra warn reason and remove navigator_webdriver.
      return makeDeterministicReport(report, {
        warnReasons: [
          { id: "webgl_missing", severity: "medium", points: 5, message: "WebGL missing" },
          { id: "proxy_headers", severity: "medium", points: 10, message: "Extra proxy headers" }
        ]
      });
    });

    await page.goto("/");
    const warnBtn = page.locator('#checksFilters [data-status-filter="warn"]');
    await expect(warnBtn).toBeEnabled({ timeout: 20_000 });
    const initialWarn = Number(await warnBtn.locator("[data-filter-count]").textContent());

    await warnBtn.click();
    await expect(warnBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#checks .check-item")).toHaveCount(initialWarn);

    await page.locator("#runBtn").click();
    await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 20_000 });
    await expect(warnBtn).toHaveAttribute("aria-pressed", "true");
    const updatedWarn = Number(await warnBtn.locator("[data-filter-count]").textContent());
    expect(updatedWarn).toBe(initialWarn + 1);
    await expect(page.locator("#checks .check-item")).toHaveCount(updatedWarn);
  });

  test("updates counts and results after completing the interaction test", async ({ page }) => {
    await routeReport(page, (report, _call, postedClient) => ({
      ...report,
      client: {
        ...report.client,
        interaction: postedClient?.interaction || report.client?.interaction
      }
    }));

    await page.goto("/");
    const passBtn = page.locator('#checksFilters [data-status-filter="pass"]');
    const naBtn = page.locator('#checksFilters [data-status-filter="na"]');
    await expect(passBtn).toBeEnabled({ timeout: 20_000 });

    const initialPass = Number(await passBtn.locator("[data-filter-count]").textContent());
    const initialNa = Number(await naBtn.locator("[data-filter-count]").textContent());

    await page.locator('[data-tells-target="start"]').click();
    const input = page.locator('[data-tells-target="phrase"]');
    await expect(input).toBeEnabled();
    await input.fill("tells check 42");
    await page.locator('[data-tells-target="submit"]').click();

    await expect(page.locator("#challengeStatus")).toContainText("Interaction test complete. The verdict is shown above.", { timeout: 20_000 });
    await expect(naBtn.locator("[data-filter-count]")).toHaveText(String(initialNa - 1));
    await expect(passBtn.locator("[data-filter-count]")).toHaveText(String(initialPass + 1));
    await passBtn.click();
    await expect(page.locator("#checks .check-name", { hasText: "Interaction" })).toBeVisible();
  });

  test("supports keyboard activation, verdict navigation, expandable details, and keeps JSON export unchanged", async ({ page }) => {
    await routeReport(page, (report) =>
      makeDeterministicReport(report, {
        failReasons: [{ id: "navigator_webdriver", severity: "high", points: 35, message: "WebDriver present" }]
      })
    );

    await page.goto("/");
    const allBtn = page.locator('#checksFilters [data-status-filter="all"]');
    const failBtn = page.locator('#checksFilters [data-status-filter="fail"]');
    await expect(allBtn).toBeEnabled({ timeout: 20_000 });

    const rawJsonBefore = await page.locator("#jsonOut").textContent();

    // Keyboard navigation and focus visibility.
    await allBtn.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(failBtn).toBeFocused();
    const outlineStyle = await failBtn.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outlineStyle).not.toBe("none");

    await page.keyboard.press("Enter");
    await expect(failBtn).toHaveAttribute("aria-pressed", "true");

    // Space also activates filter buttons.
    await allBtn.focus();
    await page.keyboard.press("Space");
    await expect(allBtn).toHaveAttribute("aria-pressed", "true");
    await expect(failBtn).toHaveAttribute("aria-pressed", "false");
    await failBtn.focus();
    await page.keyboard.press("Enter");
    await expect(failBtn).toHaveAttribute("aria-pressed", "true");

    // Verdict navigation anchors remain attached even when Behavior has 0 Fail checks.
    const verdictLinks = page.locator("#verdictGroups .verdict-line");
    await expect(verdictLinks).toHaveCount(3);
    for (const href of await verdictLinks.evaluateAll((links) => links.map((l) => l.getAttribute("href")))) {
      await expect(page.locator(href)).toBeAttached();
    }

    // Expandable check details still open while filtered.
    const firstCheckDetails = page.locator("#checks .check-item details").first();
    await firstCheckDetails.locator("summary").click();
    await expect(firstCheckDetails).toHaveAttribute("open", "");
    await expect(firstCheckDetails.locator(".check-detail")).toBeVisible();

    // Raw JSON export output is untouched by UI filtering.
    expect(await page.locator("#jsonOut").textContent()).toBe(rawJsonBefore);
  });
});

test.describe("verdict track in forced colours", () => {
  test.use({ forcedColors: "active" });

  test("the three verdict bands stay distinguishable with forced colours active", async ({ page }) => {
    // Force colours override author backgrounds; without the fix all three bands
    // compute to the same Canvas white and the track vanishes.
    await page.goto("/");
    await expect(page.locator("#verdictWord")).not.toHaveText("In progress", { timeout: 20_000 });

    const bands = await page.locator(".verdict-band").evaluateAll((els) =>
      els.map((el) => {
        const cs = getComputedStyle(el);
        return { background: cs.backgroundColor, borderColor: cs.borderColor };
      })
    );
    expect(bands).toHaveLength(3);
    const bg = bands.map((b) => b.background);
    // Each band must keep its own fill and not collapse to a single colour.
    expect(new Set(bg).size).toBe(3);
  });
});
