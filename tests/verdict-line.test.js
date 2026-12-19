// Intent: blowhorn#1501, "a one-line verdict people can quote". The line claims only what the score, the reasons
// and the coverage hold, and says so when an evidence check did not run.
import { describe, expect, it } from "vitest";
import { verdictLine } from "../src/report-verdict.js";

const ALL = ["ip_intelligence", "managed_bot_score", "webrtc", "dns_resolver", "behavior", "interaction_challenge"];
const coverage = (unchecked = []) => ({ level: "high", checked: ALL.filter((id) => !unchecked.includes(id)), unchecked });

describe("verdictLine", () => {
  it("states a clean human run with every evidence check run", () => {
    expect(verdictLine({ score: 96, classification: "likely_human", coverage: coverage(), reasons: [] }))
      .toBe("Looks human: 96/100, no signals flagged; 6 of 6 evidence checks ran.");
  });

  it("does not call a run clean when a check did not run, and names the check", () => {
    expect(verdictLine({ score: 100, classification: "likely_human", coverage: coverage(["managed_bot_score", "dns_resolver"]), reasons: [] }))
      .toBe("Looks human: 100/100, no signals flagged by the checks that ran; 4 of 6 evidence checks ran (not run: Cloudflare bot score, DNS resolver).");
  });

  it("leads with the highest-severity signal, ties broken by points", () => {
    const reasons = [
      { id: "timezone_mismatch", severity: "medium", points: 14 },
      { id: "webrtc_public_ip_mismatch", severity: "high", points: 25 },
      { id: "browser_edge_latency_gap", severity: "low", points: 8 }
    ];
    expect(verdictLine({ score: 53, classification: "suspicious", coverage: coverage(), reasons }))
      .toBe('Hard to tell: 53/100, 3 signals flagged, led by "WebRTC address differs from the request"; 6 of 6 evidence checks ran.');
  });

  it("uses the singular for one signal and one check", () => {
    const line = verdictLine({
      score: 40,
      classification: "likely_bot",
      coverage: { level: "low", checked: ["ip_intelligence"], unchecked: [] },
      reasons: [{ id: "navigator_webdriver", severity: "high", points: 60 }]
    });
    expect(line).toBe('Looks like a bot: 40/100, 1 signal flagged, led by "WebDriver detected"; 1 of 1 evidence check ran.');
  });
});
