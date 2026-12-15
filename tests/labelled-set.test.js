import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate, parseNdjson } from "../scripts/calibrate.mjs";
import { buildLabelledRows, captureSource } from "../scripts/labelled-set.mjs";
import { scoreReport } from "../src/report-verdict.js";

// The labelled calibration set (#117): bot rows are the automation captures, human rows
// are the constructed known-good reports. The pinned numbers below are the results table
// in the README Methodology section; a weight or threshold change that moves them fails
// here until the table is updated with the new numbers in the same change.
describe("labelled calibration set", () => {
  const rows = buildLabelledRows();

  it("assembles bot captures and constructed human reports with sources", () => {
    expect(rows.filter((row) => row.label === "bot")).toHaveLength(39);
    expect(rows.filter((row) => row.label === "human")).toHaveLength(5);
    expect(rows.every((row) => row.source && row.provenance && row.report.server && row.report.client)).toBe(true);
    const human = rows.filter((row) => row.label === "human");
    expect(human.every((row) => row.provenance.includes("not a real capture"))).toBe(true);
    // The NDJSON the builder prints is the NDJSON calibrate reads.
    const parsed = parseNdjson(rows.map((row) => JSON.stringify(row)).join("\n"));
    expect(parsed).toHaveLength(rows.length);
  });

  it("groups captures by tool, keeping headed runs separate", () => {
    expect(captureSource("patchright-chrome-158-headed-macos-run-1")).toBe("patchright-headed");
    expect(captureSource("patchright-chrome-158-macos-run-1")).toBe("patchright");
    expect(captureSource("camoufox-158-macos-run-1")).toBe("camoufox");
    expect(captureSource("playwright-chromium-156-linux")).toBe("playwright");
  });

  it("scores every capture to its manifest classification", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("./e2e/fixtures/captures/manifest.json", import.meta.url), "utf8")
    );
    const expected = new Map(
      manifest.fixtures.map((entry) => [entry.id, entry.expectedClassification ?? "likely_bot"])
    );
    for (const row of rows.filter((item) => expected.has(item.id))) {
      expect(scoreReport(row.report).classification, row.id).toBe(expected.get(row.id));
    }
  });

  it("pins the current recall and false-alarm table", () => {
    const result = evaluate(rows);
    expect(result.bots).toBe(39);
    expect(result.humans).toBe(5);
    // 26 of 39 automation captures flagged (suspicious or likely_bot); the 13 that pass
    // are nodriver, patchright-headed, stagehand and undetected-chromedriver (3 each)
    // plus one camoufox run. No constructed human report is flagged, on a sample of 5,
    // so the interval stays wide and no threshold moves on this table alone.
    expect(result.bot_recall).toBeCloseTo(26 / 39);
    expect(result.bot_recall_ci.low).toBeCloseTo(0.51, 2);
    expect(result.bot_recall_ci.high).toBeCloseTo(0.794, 2);
    expect(result.human_false_alarm_rate).toBe(0);
    expect(result.human_false_alarm_ci.high).toBeCloseTo(0.434, 2);
    expect(result.by_source["nodriver (bot)"]).toEqual({ runs: 3, flagged: 0 });
    expect(result.by_source["known-good-constructed (human)"]).toEqual({ runs: 5, flagged: 0 });
  });
});
