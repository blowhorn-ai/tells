import { test, expect } from "@playwright/test";

const CARDS = [
  {
    id: "reasons",
    title: "Top tells",
    headline: "User-agent mismatch leads",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "User-agent mismatch leads",
    data: { reasons: [{ id: "ua_mismatch", share: 30, runs: 30 }] }
  },
  {
    id: "verdicts",
    title: "Verdict split",
    headline: "60% likely human",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "60% likely human",
    data: {
      histogram: [{ bucket: 8, runs: 60 }, { bucket: 5, runs: 25 }],
      classes: [{ class: "likely_human", share: 60, runs: 60 }]
    }
  },
  {
    id: "pairs",
    title: "Paired tells",
    headline: "Common pairs",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "Common pairs",
    data: { pairs: [{ a: "missing_accept", b: "ua_mismatch", share: 18, runs: 18 }] }
  },
  {
    id: "datacenter",
    title: "Datacenter traffic",
    headline: "Datacenter share",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "Datacenter share",
    data: { datacenter: [{ class: "likely_bot", share: 100, runs: 15, datacenter: 15 }] }
  },
  {
    id: "falsealarm",
    title: "The false alarm rate",
    headline: "14.3% of runs that completed the human interaction challenge were still flagged",
    sample: 70,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "14.3% false alarm rate",
    data: { share: 14.3, flagged: 10, completed: 70 }
  },
  {
    id: "browsers",
    title: "Browser cohorts",
    headline: "Flagged by browser",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "Flagged by browser",
    data: { overall_flagged_share: 40, browsers: [{ cohort: "Chrome 126", share: 10, runs: 40 }] }
  },
  {
    id: "checks",
    title: "Check coverage",
    headline: "Checks run",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "Checks run",
    data: { checks: [{ name: "Request profile", statuses: { checked: 100 }, runs: 100 }] }
  },
  {
    id: "countries",
    title: "Top countries",
    headline: "Where traffic comes from",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "Where traffic comes from",
    data: { countries: [{ country: "US", share: 50 }, { country: "GB", share: 50 }] }
  },
  {
    id: "standouts",
    title: "Standout cohorts",
    headline: "Unexpected rates",
    sample: 100,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "Unexpected rates",
    data: { standouts: [{ cohort: "HeadlessChrome on Linux", runs: 15, flagged: 15, share: 100, expected: 6, excess: 9 }] }
  },
  {
    id: "extensions",
    title: "Extensions found",
    headline: "Grammarly was found in 25% of runs with extension checks",
    sample: 40,
    window_days: 30,
    as_of: "2026-12-03",
    quote: "Grammarly was found in 25% of runs with extension checks",
    data: {
      products: [{ id: "grammarly", name: "Grammarly", category: "writing_assistant", runs: 10, share: 25 }],
      weeks: [{ week: "2026-11-30", runs: 40, products: [{ id: "grammarly", runs: 10, share: 25 }] }],
      min_runs: 5,
      note: "Detection is partial: id probes run on Chromium browsers only, and a miss is not proof that an extension is absent."
    }
  }
];

test("insights only show View as table on chart/tile cards, not single-stat or plain-table cards", async ({ page }) => {
  await page.route("**/api/insights?*", (route) => route.fulfill({
    json: { enabled: true, empty: false, cards: CARDS }
  }));

  await page.goto("/insights/");
  await expect(page.locator("#cards .insight")).toHaveCount(CARDS.length);

  for (const id of ["falsealarm", "checks", "standouts"]) {
    await expect(page.locator(`#card-${id} [data-plain]`)).toHaveCount(0);
    await expect(page.locator(`#card-${id} [data-share]`)).toHaveCount(1);
  }

  for (const id of ["reasons", "verdicts", "pairs", "datacenter", "browsers", "countries", "extensions"]) {
    const toggle = page.locator(`#card-${id} [data-plain]`);
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toHaveText("View as table");
  }

  const reasonsToggle = page.locator("#card-reasons [data-plain]");
  await reasonsToggle.click();
  await expect(page.locator("#card-reasons")).toHaveClass(/as-table/);
  await expect(reasonsToggle).toHaveText("View as bars");
  await expect(reasonsToggle).toHaveAttribute("aria-pressed", "true");

  const weeks = page.locator("#card-extensions [data-weeks]");
  await expect(page.locator("#card-extensions .ext-weeks")).toBeHidden();
  await weeks.click();
  await expect(page.locator("#card-extensions")).toHaveClass(/by-week/);
  await expect(page.locator("#card-extensions .ext-weeks")).toBeVisible();
  await expect(page.locator("#card-extensions .ext-ranked")).toBeHidden();
  await expect(weeks).toHaveAttribute("aria-pressed", "true");
});

// Holds each window's response until the test settles it, so the arrival order is fixed.
async function holdInsights(page) {
  const held = new Map();
  await page.route("**/api/insights?*", (route) => {
    held.set(new URL(route.request().url()).searchParams.get("window"), route);
  });
  return async (days, outcome) => {
    await expect.poll(() => held.has(days)).toBe(true);
    const route = held.get(days);
    const done = page.waitForEvent(outcome === "failed" ? "requestfailed" : "requestfinished", (r) => r === route.request());
    if (outcome === "failed") await route.abort();
    else if (outcome === "empty") await route.fulfill({ json: { enabled: true, empty: true, cards: [] } });
    else await route.fulfill({ json: { enabled: true, empty: false, cards: [{ ...CARDS[0], headline: `${days} day result`, window_days: Number(days) }] } });
    await done;
  };
}

for (const outcome of ["success", "empty", "failed"]) {
  test(`insights ignore a superseded ${outcome} response`, async ({ page }) => {
    const settle = await holdInsights(page);
    await page.goto("/insights/");
    await settle("30");
    await page.getByRole("button", { name: "90 days" }).click();
    await page.getByRole("button", { name: "7 days" }).click();
    await settle("7");
    await expect(page.locator("#card-reasons h2")).toHaveText("7 day result");

    await settle("90", outcome);
    await expect(page.locator("#card-reasons h2")).toHaveText("7 day result");
    await expect(page.locator("#card-reasons [data-permalink]")).toHaveAttribute("href", /window=7#card-reasons$/);
  });
}

test("insights show no cards from the previous window while the next one is pending", async ({ page }) => {
  const settle = await holdInsights(page);
  await page.goto("/insights/");
  await settle("30");
  await expect(page.locator("#cards .insight")).toHaveCount(1);

  await page.getByRole("button", { name: "7 days" }).click();
  await expect(page.locator("#cards .insight")).toHaveCount(0);
  await settle("7");
  await expect(page.locator("#card-reasons h2")).toHaveText("7 day result");
});

// Loads the cards with a clipboard that records what is written to it, or refuses the write.
async function openWithClipboard(page, path, { fails = false } = {}) {
  await page.addInitScript((refuse) => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          if (refuse) throw new Error("denied");
          window.copied.push(text);
        }
      }
    });
  }, fails);
  await page.route("**/api/insights?*", (route) => route.fulfill({
    json: { enabled: true, empty: false, cards: CARDS }
  }));
  await page.goto(path);
  await expect(page.locator("#cards .insight")).toHaveCount(CARDS.length);
}

for (const path of ["/insights/?window=30", "/insights/"]) {
  test(`Link copies the permalink, says so and jumps to the card from ${path}`, async ({ page, baseURL }) => {
    await openWithClipboard(page, path);
    await page.evaluate(() => { window.sameDocument = true; });

    await page.locator("#card-datacenter [data-permalink]").click();

    const permalink = `${baseURL}/insights/?window=30#card-datacenter`;
    await expect(page.locator('[data-status="datacenter"]')).toHaveText("Link copied.");
    await expect(page).toHaveURL(permalink);
    expect(await page.evaluate(() => window.copied)).toEqual([permalink]);
    // A reload would have dropped the message and this marker.
    expect(await page.evaluate(() => window.sameDocument)).toBe(true);
  });
}

test("Link says when the permalink could not be copied, and still jumps to the card", async ({ page }) => {
  await openWithClipboard(page, "/insights/?window=30", { fails: true });

  await page.locator("#card-datacenter [data-permalink]").click();

  await expect(page.locator('[data-status="datacenter"]')).toHaveText("Copy failed. Copy the address bar instead.");
  await expect(page).toHaveURL(/#card-datacenter$/);
});

test("the selected window is marked in forced colors", async ({ browser }) => {
  const context = await browser.newContext({ forcedColors: "active" });
  const page = await context.newPage();
  await page.route("**/api/insights?*", (route) => route.fulfill({
    json: { enabled: true, empty: false, cards: CARDS }
  }));
  await page.goto("/insights/");
  await expect(page.locator("#cards .insight")).toHaveCount(CARDS.length);

  const rgb = (style) => style.match(/[\d.]+/g).slice(0, 3).join(",");
  const selected = page.getByRole("button", { name: "30 days" });
  const unselected = page.getByRole("button", { name: "7 days" });
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  const colours = async (locator) => locator.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { background: cs.backgroundColor, color: cs.color };
  });
  const on = await colours(selected);
  const off = await colours(unselected);
  // Forced colors overrides the teal background, so without system colours both
  // buttons compute to the same white background and black text.
  expect(rgb(on.background)).not.toBe(rgb(off.background));
  expect(rgb(on.color)).not.toBe(rgb(off.color));
  await context.close();
});

test("Link leaves modified and middle clicks to the browser", async ({ page }) => {
  await openWithClipboard(page, "/insights/?window=30");
  const link = page.locator("#card-datacenter [data-permalink]");

  for (const options of [{ modifiers: ["Control"] }, { modifiers: ["Meta"] }, { modifiers: ["Shift"] }, { button: "middle" }]) {
    await link.click(options);
  }

  await expect(page.locator('[data-status="datacenter"]')).toHaveText("");
  expect(await page.evaluate(() => window.copied)).toEqual([]);
});
