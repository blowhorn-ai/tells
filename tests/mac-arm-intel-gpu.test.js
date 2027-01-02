import { describe, expect, it } from "vitest";
import { scoreReport } from "../src/report-verdict.js";

// Renderer and vendor strings for the flagged case come from the capture in #78
// (Dolphin Anty, default profile, macOS 15.3.2).
const INTEL = "ANGLE (Intel, ANGLE Metal Renderer: Intel(R) Iris(TM) Plus Graphics, Unspecified Version)";
const APPLE = "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)";

function flagged({ platform = "macOS", architecture, renderer, vendor }) {
  const client = {
    browser: { userAgentData: { platform, highEntropy: { architecture } } },
    fingerprints: {
      webgl: { supported: true, params: { unmaskedRenderer: renderer } },
      webgpu: { adapterInfo: { vendor } }
    }
  };
  return scoreReport({ server: {}, client }).reasons.some((r) => r.id === "mac_arm_intel_gpu");
}

describe("mac_arm_intel_gpu", () => {
  it("flags the #78 capture: ARM Mac with an Intel GPU", () => {
    expect(flagged({ architecture: "arm", renderer: INTEL, vendor: "intel" })).toBe(true);
  });

  it("flags an Intel GPU seen through only one API", () => {
    expect(flagged({ architecture: "arm", renderer: INTEL })).toBe(true);
    expect(flagged({ architecture: "arm", vendor: "intel" })).toBe(true);
  });

  it("does not flag a real Intel Mac", () => {
    expect(flagged({ architecture: "x86", renderer: INTEL, vendor: "intel" })).toBe(false);
  });

  it("does not flag Rosetta, which reports arm with an Apple GPU", () => {
    expect(flagged({ architecture: "arm", renderer: APPLE.replace("M1", "M5"), vendor: "apple" })).toBe(false);
  });

  it("does not flag Apple Silicon or missing GPU data", () => {
    expect(flagged({ architecture: "arm", renderer: APPLE, vendor: "apple" })).toBe(false);
    expect(flagged({ architecture: "arm" })).toBe(false);
  });

  it("does not flag other platforms", () => {
    expect(flagged({ platform: "Linux", architecture: "arm", renderer: INTEL })).toBe(false);
  });
});
