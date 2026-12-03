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

  for (const id of ["reasons", "verdicts", "pairs", "datacenter", "browsers", "countries"]) {
    const toggle = page.locator(`#card-${id} [data-plain]`);
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toHaveText("View as table");
  }

  const reasonsToggle = page.locator("#card-reasons [data-plain]");
  await reasonsToggle.click();
  await expect(page.locator("#card-reasons")).toHaveClass(/as-table/);
  await expect(reasonsToggle).toHaveText("View as bars");
  await expect(reasonsToggle).toHaveAttribute("aria-pressed", "true");
});
