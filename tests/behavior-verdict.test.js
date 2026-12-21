import { describe, expect, it } from "vitest";
import { summarizePointerMoves } from "../public/behavior-score.js";
import { buildCheckRows } from "../public/checks-view-model.js";
import { buildInteractionReport } from "../public/collect-interaction.js";
import { scoreReport, withDerivedBehavior } from "../src/report-verdict.js";
import worker from "../src/worker.js";
import { humanLike } from "./fixtures/interaction-events.js";
import { createWorkerEnv } from "./worker-env.js";

const server = { userAgent: "Mozilla/5.0" };

// Idle for 5s: base 0.12, time bonuses, then the empty-log rule sets the score to 0.03.
const idleBehavior = {
  score: 1,
  summary: {
    elapsedMs: 5000,
    eventCounts: {},
    pointerMoveSamples: 0,
    pointerDistance: 0,
    pointerSpeedStdDev: 0,
    rafStdDev: 0
  },
  recentEvents: []
};

// One click, one key and one scroll over 5s, no pointer travel.
// 0.12 + 0.08 + 0.08 + 0.10 + 0.08 + 0.08 = 0.54, which is a pass. The claimed score is a bot.
const activeBehavior = {
  score: 0.01,
  summary: {
    elapsedMs: 5000,
    eventCounts: { click: 1, keydown: 1, scroll: 1 },
    pointerMoveSamples: 0,
    pointerDistance: 0,
    pointerSpeedStdDev: 0,
    rafStdDev: 0
  },
  recentEvents: [
    { type: "click", t: 560 },
    { type: "keydown", t: 620 },
    { type: "scroll", t: 740 }
  ]
};

const behaviorReason = (verdict) => verdict.reasons.find((reason) => reason.id.startsWith("behavior_"));

describe("server-derived behaviour score", () => {
  it("scores the raw evidence when the claimed score disagrees with it", () => {
    const forgedHigh = scoreReport({ server, client: { behavior: idleBehavior } });
    const forgedLow = scoreReport({ server, client: { behavior: activeBehavior } });

    // Idle for 5s with no input at all: reported as no input, not as automated input.
    expect(behaviorReason(forgedHigh)).toMatchObject({
      id: "behavior_no_input",
      severity: "low",
      points: 0,
      data: { elapsedMs: 5000, pointerDistance: 0 }
    });
    expect(forgedHigh.score).toBe(100);
    expect(forgedHigh.classification).toBe("likely_human");
    expect(behaviorReason(forgedLow)).toBeUndefined();
    expect(forgedLow.score).toBe(100);
    expect(withDerivedBehavior({ behavior: idleBehavior }).behavior.score).toBe(0.03);
    expect(withDerivedBehavior({ behavior: idleBehavior }).behavior.claimedScore).toBe(1);
    expect(withDerivedBehavior({ behavior: activeBehavior }).behavior.score).toBe(0.54);
    expect(withDerivedBehavior({ behavior: activeBehavior }).behavior.claimedScore).toBe(0.01);
  });

  it("reports a no-input run as no input on the behaviour check row", () => {
    const verdict = scoreReport({ server, client: { behavior: idleBehavior } });
    const row = buildCheckRows({ server, client: { behavior: idleBehavior }, verdict })
      .find((item) => item.name === "Behavioural classification");

    expect(verdict.reasons.map((reason) => reason.id)).toEqual(["behavior_no_input"]);
    expect(row.status).toBe("warn");
    expect(row.summary).toBe("No pointer or key input observed during the run");
  });

  it("caps the verdict at suspicious when a single high severity finding fires", () => {
    // A 100ms still run: no time to show input, so the low score is observed-input
    // behaviour, not a no-input run. One high finding, 25 points, score 75.
    const shortStill = {
      score: 1,
      summary: {
        elapsedMs: 100,
        eventCounts: {},
        pointerMoveSamples: 0,
        pointerDistance: 0,
        pointerSpeedStdDev: 0,
        rafStdDev: 0
      },
      recentEvents: []
    };
    const verdict = scoreReport({ server, client: { behavior: shortStill } });

    expect(behaviorReason(verdict)).toMatchObject({
      id: "behavior_score_low",
      severity: "high",
      points: 25
    });
    expect(verdict.score).toBe(75);
    expect(verdict.classification).toBe("suspicious");
    expect(verdict.risk).toBe("medium");
  });

  it("does not treat missing or inconsistent behaviour evidence as a pass", () => {
    const missing = scoreReport({ server, client: { behavior: { score: 1 } } });
    const inconsistent = scoreReport({
      server,
      client: {
        behavior: {
          score: 1,
          summary: {
            elapsedMs: 5000,
            eventCounts: { pointermove: 1 },
            pointerMoveSamples: 5,
            pointerDistance: 400,
            pointerSpeedStdDev: 0.5,
            rafStdDev: 1
          },
          recentEvents: [{ type: "pointermove", t: 10, x: 0, y: 0 }]
        }
      }
    });
    const absent = scoreReport({ server, client: {} });

    for (const verdict of [missing, inconsistent, absent]) {
      expect(behaviorReason(verdict)).toMatchObject({
        id: "behavior_evidence_invalid",
        severity: "high",
        points: 25
      });
      expect(verdict.score).toBe(75);
      // One high finding at 75: the severity cap holds the verdict at suspicious.
      expect(verdict.classification).toBe("suspicious");
      expect(verdict.risk).toBe("medium");
      expect(verdict.reasons.map((reason) => reason.id)).not.toContain("behavior_score_low");
      expect(verdict.reasons.map((reason) => reason.id)).not.toContain("behavior_score_borderline");
    }

    const shown = withDerivedBehavior({ behavior: { score: 1 } });
    const row = buildCheckRows({ server, client: shown, verdict: missing }).find((item) => item.name === "Behavioural classification");
    expect(shown.behavior).toBeUndefined();
    expect(row.status).not.toBe("pass");
    expect(row.status).toBe("fail");
  });

  it("leaves a server-only check without a behaviour penalty", () => {
    const verdict = scoreReport({ server, client: null });
    expect(verdict.reasons.map((reason) => reason.id)).not.toContain("behavior_evidence_invalid");
    expect(verdict.score).toBe(100);
  });

  it("scores summary totals when the event log is longer than the posted tail", () => {
    // 31 pointer samples: the page posts the last 30, all sitting on one point. The dropped
    // sample is what the summary's distance refers to, so the tail distance is not the total.
    const moves = Array.from({ length: 31 }, (_, index) => ({
      type: "pointermove",
      t: 100 + index * 50,
      x: index === 0 ? 0 : 10,
      y: 0
    }));
    const behavior = {
      score: 0.01,
      summary: {
        elapsedMs: 5000,
        eventCounts: { pointermove: 31 },
        pointerMoveSamples: 31,
        pointerDistance: 500,
        pointerSpeedStdDev: 0.5,
        rafStdDev: 0
      },
      recentEvents: moves.slice(1)
    };

    const verdict = scoreReport({ server, client: { behavior } });

    expect(behaviorReason(verdict)).toBeUndefined();
    expect(verdict.score).toBe(100);
    expect(withDerivedBehavior({ behavior }).behavior.score).toBe(0.71);
    expect(withDerivedBehavior({ behavior }).behavior.claimedScore).toBe(0.01);
  });

  it("adds the interaction-test bonus from the validated report, not from the claimed score", () => {
    const { events, task } = humanLike();
    const interaction = buildInteractionReport(events, task);
    const keyOnly = {
      score: 1,
      summary: {
        elapsedMs: 5000,
        eventCounts: { keydown: 1 },
        pointerMoveSamples: 0,
        pointerDistance: 0,
        pointerSpeedStdDev: 0,
        rafStdDev: 0
      },
      recentEvents: [{ type: "keydown", t: 620 }]
    };
    const keyWithout = scoreReport({ server, client: { behavior: keyOnly } });
    const keyWith = scoreReport({ server, client: { behavior: keyOnly, interaction } });

    expect(behaviorReason(keyWithout)).toMatchObject({ id: "behavior_score_borderline", points: 12 });
    expect(keyWithout.score).toBe(88);
    expect(behaviorReason(keyWith)).toBeUndefined();
    expect(keyWith.score).toBe(100);
    expect(withDerivedBehavior({ behavior: keyOnly, interaction }).behavior.score).toBe(0.52);
  });

  it("returns the derived score from POST /api/report and keeps the claimed score as a cross-check", async () => {
    const response = await worker.fetch(new Request("https://amiabot.example/api/report", {
      method: "POST",
      headers: {
        accept: "application/json",
        "accept-language": "en",
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0"
      },
      body: JSON.stringify({ behavior: idleBehavior })
    }), createWorkerEnv(), {});
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.client.behavior.score).toBe(0.03);
    expect(body.client.behavior.claimedScore).toBe(1);
    expect(body.verdict.reasons.map((reason) => reason.id)).toContain("behavior_no_input");
    expect(body.verdict.score).toBe(100);
    expect(body.verdict.classification).toBe("likely_human");
  });
});

describe("decisive markers and the named classification rule", () => {
  const base = () => ({ server: { userAgent: "Mozilla/5.0 Chrome/120" }, client: { browser: {} } });
  it("classifies navigator.webdriver alone as likely_bot with the rule named", () => {
    const report = base();
    report.client.browser.webdriver = true;
    const verdict = scoreReport(report);
    expect(verdict.classification).toBe("likely_bot");
    expect(verdict.classification_rule).toBe("decisive:navigator_webdriver");
  });
  it("names the score rule when nothing overrides it", () => {
    const verdict = scoreReport({ server: { userAgent: "Mozilla/5.0 Chrome/120" } });
    expect(verdict.classification_rule).toBe("score");
  });
});

describe("high severity cap is named", () => {
  it("says high_severity_cap when a 75+ score is held at suspicious", () => {
    const verdict = scoreReport({ server: { userAgent: "Mozilla/5.0 Chrome/120" }, client: { browser: {} } });
    expect(verdict.score).toBeGreaterThanOrEqual(75);
    expect(verdict.classification).toBe("suspicious");
    expect(verdict.classification_rule).toBe("high_severity_cap");
  });
});

describe("category caps", () => {
  it("caps stacked network reasons and reports the cap", () => {
    const verdict = scoreReport({
      server: { userAgent: "Mozilla/5.0 Chrome/120", ipIntel: { normalized: { isTor: true, isProxy: true, isVpn: true, isCrawler: true } } }
    });
    const network = verdict.category_caps.find((cap) => cap.category === "network");
    expect(network).toEqual({ category: "network", raw_points: 145, cap: 45 });
    expect(verdict.score).toBe(100 - 45 - 25 * 0);
  });
});

describe("coverage", () => {
  it("reports low coverage when nothing beyond headers could be checked", () => {
    const verdict = scoreReport({ server: { userAgent: "Mozilla/5.0 Chrome/120" } });
    expect(verdict.coverage.level).toBe("low");
    expect(verdict.coverage.unchecked).toContain("ip_intelligence");
    expect(verdict.coverage.unchecked).toContain("interaction_challenge");
  });
  it("lists the checks that ran", () => {
    const verdict = scoreReport({ server: { userAgent: "Mozilla/5.0 Chrome/120", ipIntel: { normalized: {} }, cloudflareBotManagement: { available: true, score: 90 } } });
    expect(verdict.coverage.checked).toEqual(["ip_intelligence", "managed_bot_score"]);
    expect(verdict.coverage.level).toBe("medium");
  });
});

describe("behavior input classes (#121)", () => {
  it("treats a long scroll-only session as inconclusive (behavior_no_input, 0 points, unchecked coverage)", () => {
    const readingOnly = {
      score: 0.4,
      summary: {
        elapsedMs: 5000,
        eventCounts: { scroll: 3 },
        pointerMoveSamples: 0,
        pointerDistance: 0,
        pointerSpeedStdDev: 0,
        rafStdDev: 0,
        touchEvents: 0
      },
      recentEvents: [
        { type: "scroll", t: 800, x: 0, y: 120 },
        { type: "scroll", t: 1600, x: 0, y: 280 },
        { type: "scroll", t: 2400, x: 0, y: 420 }
      ]
    };

    const verdict = scoreReport({ server, client: { behavior: readingOnly } });
    expect(behaviorReason(verdict)).toMatchObject({
      id: "behavior_no_input",
      severity: "low",
      points: 0
    });
    expect(verdict.reasons.map((r) => r.id)).not.toContain("behavior_score_low");
    expect(verdict.reasons.map((r) => r.id)).not.toContain("behavior_score_borderline");
    expect(verdict.score).toBe(100);
    expect(verdict.classification).toBe("likely_human");
    expect(verdict.coverage.unchecked).toContain("behavior");
    expect(verdict.coverage.checked).not.toContain("behavior");
  });

  it("still scores a short scroll-only session (<= 3500ms)", () => {
    const shortScroll = {
      score: 0.9,
      summary: {
        elapsedMs: 2000,
        eventCounts: { scroll: 2 },
        pointerMoveSamples: 0,
        pointerDistance: 0,
        pointerSpeedStdDev: 0,
        rafStdDev: 0,
        touchEvents: 0
      },
      recentEvents: [
        { type: "scroll", t: 500, x: 0, y: 100 },
        { type: "scroll", t: 1200, x: 0, y: 200 }
      ]
    };

    const verdict = scoreReport({ server, client: { behavior: shortScroll } });
    expect(behaviorReason(verdict)).toMatchObject({
      id: "behavior_score_borderline",
      severity: "medium",
      points: 12
    });
    expect(verdict.score).toBe(88);
    expect(verdict.coverage.checked).toContain("behavior");
  });

  it("still scores a long session combining scroll with click or keydown", () => {
    const scrollWithClick = {
      score: 0.9,
      summary: {
        elapsedMs: 5000,
        eventCounts: { scroll: 2, click: 1 },
        pointerMoveSamples: 0,
        pointerDistance: 0,
        pointerSpeedStdDev: 0,
        rafStdDev: 0,
        touchEvents: 0
      },
      recentEvents: [
        { type: "scroll", t: 700, x: 0, y: 120 },
        { type: "click", t: 1200 },
        { type: "scroll", t: 2000, x: 0, y: 240 }
      ]
    };
    const scrollWithKey = {
      score: 0.9,
      summary: {
        elapsedMs: 5000,
        eventCounts: { scroll: 2, keydown: 1 },
        pointerMoveSamples: 0,
        pointerDistance: 0,
        pointerSpeedStdDev: 0,
        rafStdDev: 0,
        touchEvents: 0
      },
      recentEvents: [
        { type: "scroll", t: 700, x: 0, y: 120 },
        { type: "keydown", t: 1200 },
        { type: "scroll", t: 2000, x: 0, y: 240 }
      ]
    };

    for (const behavior of [scrollWithClick, scrollWithKey]) {
      const verdict = scoreReport({ server, client: { behavior } });
      expect(behaviorReason(verdict)).toMatchObject({
        id: "behavior_score_borderline",
        severity: "medium",
        points: 12
      });
      expect(verdict.coverage.checked).toContain("behavior");
    }
  });

  it("keeps full credit for touch and mouse sessions", () => {
    const touchEvents = [
      { type: "pointerdown", t: 200, pointerType: "touch" },
      { type: "pointerup", t: 280, pointerType: "touch" },
      { type: "pointerdown", t: 500, pointerType: "touch" },
      { type: "pointerup", t: 590, pointerType: "touch" },
      { type: "scroll", t: 750, x: 0, y: 150 },
      { type: "pointerdown", t: 1100, pointerType: "touch" },
      { type: "pointerup", t: 1180, pointerType: "touch" },
      { type: "pointerdown", t: 1500, pointerType: "touch" },
      { type: "pointerup", t: 1580, pointerType: "touch" },
      { type: "scroll", t: 1900, x: 0, y: 320 }
    ];
    const touchBehavior = {
      score: 0.1,
      summary: {
        elapsedMs: 5000,
        eventCounts: { pointerdown: 4, pointerup: 4, scroll: 2 },
        pointerMoveSamples: 0,
        pointerDistance: 0,
        pointerSpeedStdDev: 0,
        rafStdDev: 0,
        touchEvents: 8
      },
      recentEvents: touchEvents
    };

    const mouseMoves = [
      { type: "pointermove", t: 100, x: 0, y: 0 },
      { type: "pointermove", t: 200, x: 20, y: 0 },
      { type: "pointermove", t: 300, x: 50, y: 0 },
      { type: "pointermove", t: 400, x: 75, y: 0 },
      { type: "pointermove", t: 500, x: 130, y: 0 },
      { type: "pointermove", t: 600, x: 170, y: 0 },
      { type: "pointermove", t: 700, x: 230, y: 0 },
      { type: "pointermove", t: 800, x: 300, y: 0 }
    ];
    const mousePointer = summarizePointerMoves(mouseMoves);
    const mouseBehavior = {
      score: 0.1,
      summary: {
        elapsedMs: 5000,
        eventCounts: { pointermove: 8, click: 1, scroll: 1 },
        ...mousePointer,
        rafStdDev: 0,
        touchEvents: 0
      },
      recentEvents: [
        ...mouseMoves,
        { type: "click", t: 900 },
        { type: "scroll", t: 1200, x: 0, y: 120 }
      ]
    };

    for (const behavior of [touchBehavior, mouseBehavior]) {
      const derived = withDerivedBehavior({ behavior });
      expect(derived.behavior.score).toBeGreaterThanOrEqual(0.5);
      const verdict = scoreReport({ server, client: { behavior } });
      expect(behaviorReason(verdict)).toBeUndefined();
      expect(verdict.score).toBe(100);
      expect(verdict.coverage.checked).toContain("behavior");
    }
  });
});
