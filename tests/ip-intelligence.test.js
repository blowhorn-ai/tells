// Provider answers in fixtures/ip-intelligence/: ipapi-is-without-key.json is what api.ipapi.is sent on
// 2026-12-19 for an AWS address with no key; ipinfo-unknown-token.json and ipqualityscore-invalid-key.json
// are those providers' answers to a wrong token or key on the same day; ipapi-is-with-key.json and
// ipqualityscore.json are the example answers in each provider's API documentation.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCheckRows } from "../public/checks-view-model.js";
import { lookupIpIntel } from "../src/ip-intelligence.js";
import { detectionMatrix } from "../src/report-verdict.js";
import worker from "../src/worker.js";
import { createWorkerEnv } from "./worker-env.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/ip-intelligence/${name}`, import.meta.url), "utf8"));

function answerWith(body, status = 200) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// The defect: production calls ipapi.is without a key, whose answer has carried no detection flags since
// 1 September 2026, and Tells read every missing flag as false, so every address looked clean and the
// IP reputation check counted as run.
describe("an ipapi.is answer without detection flags", () => {
  it("reports IP reputation as not run, never as a clean address", async () => {
    const fetch = answerWith(fixture("ipapi-is-without-key.json"));
    const response = await worker.fetch(new Request("https://tells.example/api/check", {
      headers: { "cf-connecting-ip": "52.95.110.1", "user-agent": "Mozilla/5.0 Chrome/126" }
    }), createWorkerEnv({ IP_INTEL_PROVIDER: "ipapi", IP_BLACKLIST_PROVIDER: "none" }), {});
    const body = await response.json();

    expect(new URL(fetch.mock.calls[0][0]).searchParams.has("key")).toBe(false);
    expect(body.server.ipIntel).toMatchObject({ provider: "ipapi.is", enabled: true, status: 200, normalized: null });
    expect(body.server.ipIntel.reason).toContain("IPAPI_IS_KEY");
    expect(body.verdict.coverage.unchecked).toContain("ip_intelligence");
    expect(body.verdict.coverage.checked).not.toContain("ip_intelligence");
    expect(detectionMatrix(body.server, null).map((row) => row.name)).not.toContain("VPN / proxy / Tor intelligence");

    const row = buildCheckRows(body).find((check) => check.name === "VPN / proxy / Tor intelligence");
    expect(row).toMatchObject({ status: "na", result: "no flags returned", summary: "IP reputation lookup returned no flags" });
  });
});

describe("an ipapi.is answer with a key", () => {
  it("reads the documented detection flags and network owner", async () => {
    const fetch = answerWith(fixture("ipapi-is-with-key.json"));
    const intel = await lookupIpIntel("107.174.138.172", "", { IPAPI_IS_KEY: "test-key" }, "ipapi");

    expect(new URL(fetch.mock.calls[0][0]).searchParams.get("key")).toBe("test-key");
    expect(intel.reason).toBeUndefined();
    expect(intel.normalized).toMatchObject({
      isDatacenter: true,
      isTor: true,
      isAbuser: true,
      isProxy: false,
      isVpn: false,
      isCrawler: false,
      providerName: "HostPapa",
      asn: 36352,
      asnType: "hosting",
      country: "US",
      timezone: "America/New_York"
    });
  });
});

// Same class of defect in the other providers: an answer that refuses the request has no flags either,
// and was read as a clean address.
describe("a provider answer that refuses the request", () => {
  it("reports an ipinfo unknown-token answer as a failed lookup", async () => {
    answerWith(fixture("ipinfo-unknown-token.json"), 403);
    const intel = await lookupIpIntel("8.8.8.8", "", { IPINFO_TOKEN: "wrong" }, "ipinfo");
    expect(intel).toEqual({ provider: "ipinfo", enabled: true, error: "ipinfo error: Unknown token", normalized: null });
  });

  it("reports an IPQualityScore invalid-key answer, sent as HTTP 200, as a failed lookup", async () => {
    answerWith(fixture("ipqualityscore-invalid-key.json"));
    const intel = await lookupIpIntel("8.8.8.8", "", { IPQUALITYSCORE_KEY: "wrong" }, "ipqs");
    expect(intel).toEqual({
      provider: "ipqs",
      enabled: true,
      error: "IPQualityScore error: Invalid or unauthorized key. Please check the API key and try again.",
      normalized: null
    });
  });
});

// IPQualityScore names its crawler flag is_crawler and has no hosting flag; a data center shows only as
// connection_type "Data Center". Tells read crawler and hosting, which are never present.
describe("an IPQualityScore answer", () => {
  it("reads crawler and data center from the fields IPQualityScore sends", async () => {
    answerWith({ ...fixture("ipqualityscore.json"), is_crawler: true, connection_type: "Data Center" });
    const intel = await lookupIpIntel("192.0.2.110", "", { IPQUALITYSCORE_KEY: "test-key" }, "ipqs");
    expect(intel.normalized).toMatchObject({ isCrawler: true, isDatacenter: true, isAbuser: true, fraudScore: 25, country: "US" });
  });

  it("reads a residential answer as not hosting", async () => {
    answerWith(fixture("ipqualityscore.json"));
    const intel = await lookupIpIntel("192.0.2.110", "", { IPQUALITYSCORE_KEY: "test-key" }, "ipqs");
    expect(intel.normalized).toMatchObject({ isCrawler: false, isDatacenter: false, connectionType: "Residential" });
  });
});
