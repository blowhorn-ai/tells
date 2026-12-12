import { describe, expect, it } from "vitest";
import { buildInteractionReport } from "../public/collect-interaction.js";
import {
  evaluateInteractionChecks,
  INTERACTION_CALIBRATED,
  INTERACTION_CALIBRATION,
  INTERACTION_THRESHOLDS
} from "../public/interaction-checks.js";
import { deriveInteractionThresholds, percentile, verdictCountsBeforeAfter } from "../scripts/calibrate.mjs";
import { humanLike, scriptedElementClick } from "./fixtures/interaction-events.js";

const SERVER = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36" };
// The Worker derives 0.54 from this, so behaviour adds no penalty and the counts isolate interaction scoring.
const PASSING_BEHAVIOR = {
  score: 0.54,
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

function click(overrides = {}) {
  return {
    target: "start",
    isTrusted: true,
    activation: "pointer",
    pointerType: "mouse",
    chain: ["pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"],
    detail: 1,
    offsetFromCentre: { dx: 3, dy: 0 },
    screenMinusClient: { dx: 2, dy: 80 },
    premoveSamples: 6,
    premovePathPx: 60,
    coalescedMin: 1,
    pressMs: 100,
    ...overrides
  };
}

// One completed human-like run whose metrics cycle through small ranges, so a fit over
// 24 runs has a spread to take percentiles of and both split halves look alike.
function humanRun(i, overrides = {}) {
  const pressMin = 60 + (i % 4) * 10;
  const median = 90 + (i % 6) * 30;
  return {
    schemaVersion: 3,
    task: { phraseLength: 14, completed: true, durationMs: 3000 + (i % 5) * 400, fullscreen: false },
    click: {
      clicks: [
        click({
          offsetFromCentre: { dx: 2 + (i % 5), dy: 0 },
          premoveSamples: 5 + (i % 4),
          premovePathPx: 40 + (i % 4) * 20,
          pressMs: pressMin
        }),
        click({ target: "submit", pressMs: 180 + (i % 4) * 20 })
      ]
    },
    typing: {
      counts: { keydown: 14, keypress: 14, beforeinput: 14, input: 14, keyup: 14, paste: 0 },
      untrusted: 0,
      inputTypes: { insertText: 14 },
      inputWithoutKeydown: 0,
      valueMatches: true,
      valueSetterNative: true,
      intervalMs: { n: 13, mean: 150 + (i % 5) * 10, median: 160, stdDev: 36, cv: 0.18 + (i % 4) * 0.02, min: 100 },
      dwellMs: { n: 14, mean: median, median, stdDev: 20, cv: 0.2, min: 60 }
    },
    focus: { phraseFocused: true, inputWhileUnfocused: 0, untrustedFocus: 0, focusWithoutGesture: 0, blurOutOfOrder: 0 },
    visibility: { trustedInput: 20, trustedWhileHidden: 0, trustedWithoutFocus: 0 },
    checks: [],
    ...overrides
  };
}

const asHumanRow = (interaction, i) => ({
  label: "human",
  received_at: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
  interaction
});
const humanRows = (count) => Array.from({ length: count }, (_, i) => asHumanRow(humanRun(i), i));
const fullReport = (interaction) => ({ server: SERVER, client: { behavior: PASSING_BEHAVIOR, interaction } });

describe("interaction calibration (#124)", () => {
  it("records why the flag cannot flip yet: the completed-run count is below the minimum", () => {
    expect(INTERACTION_CALIBRATION.minimumCompletedHumanRuns).toBe(20);
    expect(INTERACTION_CALIBRATION.nCompletedRuns).toBeLessThan(INTERACTION_CALIBRATION.minimumCompletedHumanRuns);
    expect(INTERACTION_CALIBRATED).toBe(false);
    expect(INTERACTION_CALIBRATION.window).toMatchObject({ from: "2026-11-13", to: "2026-12-12" });
  });

  it("percentile interpolates instead of snapping to an order statistic", () => {
    expect(percentile([0, 10], 0.1)).toBe(1);
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5], 0.9)).toBe(5);
  });

  it("adopts nothing below the minimum, and records n and the window it saw", () => {
    const result = deriveInteractionThresholds(humanRows(7));
    expect(result.n).toBe(7);
    expect(result.status).toBe("blocked_below_minimum");
    expect(result.readyToFlip).toBe(false);
    expect(result.adopted).toEqual(INTERACTION_THRESHOLDS);
    expect(result.window).toEqual({ from: "2026-11-01", to: "2026-11-07" });
    expect(result.guards.centrePassPx.reason).toBe("below_minimum_runs");
    // The candidate is still reported for inspection; it is just not adopted.
    expect(result.candidate.centrePassPx).toBeGreaterThan(0);
  });

  it("fits thresholds from 24 stable completed human runs and adopts them", () => {
    const result = deriveInteractionThresholds(humanRows(24));
    expect(result.n).toBe(24);
    expect(result.readyToFlip).toBe(true);
    expect(result.adopted.taskPassMs).toBe(result.candidate.taskPassMs);
    expect(result.adopted.taskPassMs).toBe(3000);
    // The farthest click per run is at least the second click's fixed 3 px offset.
    expect(result.adopted.centrePassPx).toBe(3);
    expect(result.adopted.rhythmPassMeanMs).toBe(150);
    expect(result.adopted.pressPassMinMs).toBe(60);
    expect(result.adopted.pressPassMaxMs).toBe(240);
    for (const id of ["focusUntrustedPass", "visibilityHiddenPass"]) {
      expect(result.notDerived).toContain(id);
      expect(result.adopted[id]).toBe(INTERACTION_THRESHOLDS[id]);
    }
  });

  it("keeps the current threshold when the two split halves disagree", () => {
    const rows = Array.from({ length: 24 }, (_, i) => {
      const run = humanRun(i);
      run.typing.intervalMs = { ...run.typing.intervalMs, cv: i < 12 ? 0.1 : 0.35 };
      return asHumanRow(run, i);
    });
    const result = deriveInteractionThresholds(rows);
    expect(result.guards.rhythmPassCv).toMatchObject({ adopted: false, reason: "unstable_split_half" });
    expect(result.adopted.rhythmPassCv).toBe(INTERACTION_THRESHOLDS.rhythmPassCv);
    expect(result.status).toBe("guarded");
    expect(result.readyToFlip).toBe(false);
  });

  it("counts only completed human runs toward the fit", () => {
    const rows = humanRows(24);
    const botRun = humanRun(0, { task: { phraseLength: 14, completed: true, durationMs: 12, fullscreen: false } });
    const abandoned = humanRun(0, { task: { phraseLength: 14, completed: false, durationMs: null, fullscreen: false } });
    const result = deriveInteractionThresholds([
      ...rows,
      { label: "bot", received_at: "2026-12-01T00:00:00.000Z", interaction: botRun },
      { label: "human", received_at: "2026-12-02T00:00:00.000Z", interaction: abandoned }
    ]);
    expect(result.n).toBe(24);
    expect(result.adopted.taskPassMs).toBe(3000);
    expect(result.window.to).toBe("2026-11-24");
  });

  it("evaluates checks against a supplied threshold set without changing the defaults", () => {
    const report = buildInteractionReport(humanLike().events, humanLike().task);
    const before = evaluateInteractionChecks(report).find((check) => check.id === "int_centre");
    const after = evaluateInteractionChecks(report, { ...INTERACTION_THRESHOLDS, centrePassPx: 999 })
      .find((check) => check.id === "int_centre");
    expect(before.status).toBe("pass");
    expect(after.status).toBe("warn");
    expect(after.provisional).toBe(true);
  });

  it("accepts labelled NDJSON rows whose interaction sits inside the full report", () => {
    const rows = humanRows(24).map((row) => ({ label: "human", received_at: row.received_at, report: fullReport(row.interaction) }));
    const result = deriveInteractionThresholds(rows);
    expect(result.n).toBe(24);
    expect(result.adopted.taskPassMs).toBe(3000);
    expect(result.window).toEqual({ from: "2026-11-01", to: "2026-11-24" });
  });

  it("counts verdicts before and after calibrated scoring with the adopted thresholds", () => {
    const calibration = deriveInteractionThresholds(humanRows(24));
    const human = humanRows(24).map((row) => ({ label: "human", report: fullReport(row.interaction) }));
    const botInteraction = buildInteractionReport(scriptedElementClick().events, scriptedElementClick().task);
    const rows = [...human, { label: "bot", report: fullReport(botInteraction) }];
    const counts = verdictCountsBeforeAfter(rows, calibration);
    expect(counts.runs).toBe(25);
    // Every fitted human run passes before; after, the runs sitting exactly on a fitted
    // boundary warn (the centre and premove checks are strict), costing 12 points each.
    expect(counts.before.human).toEqual({ likely_human: 24, suspicious: 0, likely_bot: 0 });
    expect(counts.after.human.likely_human).toBeGreaterThanOrEqual(20);
    expect(counts.after.human.likely_bot).toBe(0);
    // The script-made run is only suspicious while provisional; calibrated fails are high.
    expect(counts.before.bot.likely_bot).toBe(0);
    expect(counts.after.bot).toEqual({ likely_human: 0, suspicious: 0, likely_bot: 1 });
  });
});
