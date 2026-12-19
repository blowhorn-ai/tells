// Intent: tells#102 (DNS leak check) and blowhorn#1501 (one-line verdict). The resolver rule is derived in the
// Worker from the page's reading; the page's own claim is never a verdict input (VISION.md).
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/worker.js";
import { classifyDnsResolver, isIpLiteral, withDnsResolverCheck } from "../src/dns-resolver.js";
import { createWorkerEnv } from "./worker-env.js";

const EXIT_IP = "203.0.113.44";
const RESOLVER_IP = "198.51.100.7";

// What ipapi.is returns for an address, reduced to the fields src/ip-intelligence.js reads.
function intel(country, providerName = "Example Telecom") {
  return { normalized: { country, providerName } };
}

describe("classifyDnsResolver", () => {
  it("passes a resolver that is the request address, whatever its country", () => {
    expect(classifyDnsResolver({ resolverIp: EXIT_IP, exitIp: EXIT_IP, resolverCountry: "DE", exitCountry: "US" })).toBe("same_address");
  });

  it("passes a public DNS service even when its server is in another country", () => {
    expect(classifyDnsResolver({ resolverIp: RESOLVER_IP, exitIp: EXIT_IP, resolverCountry: "IE", exitCountry: "US", resolverLabel: "Ireland - Google LLC" })).toBe("public_resolver");
    expect(classifyDnsResolver({ resolverIp: RESOLVER_IP, exitIp: EXIT_IP, resolverCountry: "SG", exitCountry: "US", resolverLabel: "Cloudflare, Inc." })).toBe("public_resolver");
  });

  it("compares countries for any other resolver", () => {
    expect(classifyDnsResolver({ resolverIp: RESOLVER_IP, exitIp: EXIT_IP, resolverCountry: "US", exitCountry: "US", resolverLabel: "Comcast" })).toBe("same_country");
    expect(classifyDnsResolver({ resolverIp: RESOLVER_IP, exitIp: EXIT_IP, resolverCountry: "DE", exitCountry: "US", resolverLabel: "Deutsche Telekom" })).toBe("different_country");
  });

  it("makes no statement when a country is missing", () => {
    expect(classifyDnsResolver({ resolverIp: RESOLVER_IP, exitIp: EXIT_IP, resolverCountry: null, exitCountry: "US" })).toBeNull();
    expect(classifyDnsResolver({ resolverIp: RESOLVER_IP, exitIp: EXIT_IP, resolverCountry: "DE", exitCountry: null })).toBeNull();
  });

  it("does not take a provider whose name merely contains a public resolver's name", () => {
    expect(classifyDnsResolver({ resolverIp: RESOLVER_IP, exitIp: EXIT_IP, resolverCountry: "DE", exitCountry: "US", resolverLabel: "Googleplex Hosting GmbH" })).toBe("different_country");
  });
});

describe("isIpLiteral", () => {
  it("accepts IPv4 and IPv6 text and rejects anything else", () => {
    expect(isIpLiteral("198.51.100.7")).toBe(true);
    expect(isIpLiteral("2001:db8::53")).toBe(true);
    expect(isIpLiteral("256.1.1.1")).toBe(false);
    expect(isIpLiteral("resolver.example")).toBe(false);
    expect(isIpLiteral("<script>")).toBe(false);
    expect(isIpLiteral(null)).toBe(false);
  });
});

describe("withDnsResolverCheck", () => {
  const server = { ip: EXIT_IP, userAgent: "ua", cf: { country: "US" } };
  const reading = (extra = {}) => ({ network: { dnsResolver: { supported: true, resolverIp: RESOLVER_IP, label: "Germany - Example Telecom", ...extra } } });

  it("records a mismatch when the resolver sits in another country", async () => {
    const lookup = vi.fn(async () => intel("DE"));
    const out = await withDnsResolverCheck(reading(), server, { IP_INTEL_PROVIDER: "ipapi" }, lookup);

    expect(out.consistency.dnsResolver).toEqual({ status: "different_country", resolverIp: RESOLVER_IP, resolverCountry: "DE", exitCountry: "US" });
    expect(out.consistency.dnsResolverMismatch).toEqual(out.consistency.dnsResolver);
    expect(lookup).toHaveBeenCalledWith(RESOLVER_IP, "ua", { IP_INTEL_PROVIDER: "ipapi" }, "ipapi");
  });

  it("records no mismatch when the resolver is in the request's country", async () => {
    const out = await withDnsResolverCheck(reading(), server, {}, async () => intel("US"));
    expect(out.consistency.dnsResolver.status).toBe("same_country");
    expect(out.consistency.dnsResolverMismatch).toBeUndefined();
  });

  it("skips the lookup for a public DNS service and for the request address", async () => {
    const lookup = vi.fn();
    const google = await withDnsResolverCheck(reading({ label: "Ireland - Google LLC" }), server, {}, lookup);
    const same = await withDnsResolverCheck(reading({ resolverIp: EXIT_IP }), server, {}, lookup);

    expect(google.consistency.dnsResolver.status).toBe("public_resolver");
    expect(same.consistency.dnsResolver.status).toBe("same_address");
    expect(lookup).not.toHaveBeenCalled();
  });

  it("leaves the reading unchecked when the page got no answer or the lookup found no country", async () => {
    const failed = await withDnsResolverCheck({ network: { dnsResolver: { supported: true, error: "blocked" } } }, server, {}, vi.fn());
    const noCountry = await withDnsResolverCheck(reading(), server, {}, async () => ({ normalized: null, error: "rate limited" }));

    expect(failed.consistency.dnsResolver).toBeUndefined();
    expect(noCountry.consistency.dnsResolver).toBeUndefined();
  });

  it("ignores a resolver address that is not an IP address", async () => {
    const lookup = vi.fn();
    const out = await withDnsResolverCheck(reading({ resolverIp: "evil.example/../x" }), server, {}, lookup);
    expect(out.consistency.dnsResolver).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("drops a mismatch the page claimed for itself", async () => {
    const claimed = { ...reading(), consistency: { dnsResolverMismatch: { status: "different_country" }, dnsResolver: { status: "different_country" }, timezoneMismatch: { kept: true } } };
    const out = await withDnsResolverCheck(claimed, server, {}, vi.fn());

    expect(out.consistency).toEqual({ timezoneMismatch: { kept: true } });
  });
});

describe("POST /api/report with a DNS resolver reading", () => {
  afterEach(() => vi.unstubAllGlobals());

  // The shape api.ipapi.is returns without a key (read live on 2026-12-19): a country name and no country code.
  const countries = { [EXIT_IP]: "United States", [RESOLVER_IP]: "Germany" };
  function stubIntel() {
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      const address = new URL(url).searchParams.get("q");
      return new Response(JSON.stringify({ ip: address, company: "Example Telecom", asn: "AS64500 Example Telecom", country: countries[address] }), { status: 200 });
    }));
  }

  async function post(dnsResolver) {
    const response = await worker.fetch(new Request("https://tells.example/api/report", {
      method: "POST",
      headers: {
        accept: "*/*",
        "accept-language": "en-US",
        "cf-connecting-ip": EXIT_IP,
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
      },
      body: JSON.stringify({ network: { dnsResolver } })
    }), createWorkerEnv({ IP_INTEL_PROVIDER: "ipapi" }), {});
    return response.json();
  }

  it("warns at 0 points on a resolver abroad and does not list the DNS check as not run", async () => {
    stubIntel();
    const body = await post({ supported: true, resolverIp: RESOLVER_IP, label: "Germany - Example Telecom" });
    const found = body.verdict.reasons.find((item) => item.id === "dns_resolver_country_mismatch");

    expect(found).toMatchObject({ points: 0, severity: "low" });
    expect(body.verdict.coverage.checked).toContain("dns_resolver");
    expect(body.verdict.one_line).not.toContain("DNS resolver");
  });

  it("adds no reason for a resolver in the request's country, and still counts the check as run", async () => {
    countries[RESOLVER_IP] = "United States";
    stubIntel();
    const body = await post({ supported: true, resolverIp: RESOLVER_IP, label: "United States - Example Telecom" });
    countries[RESOLVER_IP] = "Germany";

    expect(body.verdict.reasons.some((item) => item.id === "dns_resolver_country_mismatch")).toBe(false);
    expect(body.verdict.coverage.checked).toContain("dns_resolver");
  });

  it("reads a country name the runtime does not know as not run, never as a mismatch", async () => {
    countries[RESOLVER_IP] = "Republic of Nowhere";
    stubIntel();
    const body = await post({ supported: true, resolverIp: RESOLVER_IP, label: "Nowhere - Example Telecom" });
    countries[RESOLVER_IP] = "Germany";

    expect(body.verdict.reasons.some((item) => item.id === "dns_resolver_country_mismatch")).toBe(false);
    expect(body.verdict.coverage.unchecked).toContain("dns_resolver");
  });

  it("reports the DNS check as not run when the page's lookup failed", async () => {
    stubIntel();
    const body = await post({ supported: true, error: "Failed to fetch" });

    expect(body.verdict.coverage.unchecked).toContain("dns_resolver");
    expect(body.verdict.one_line).toContain("DNS resolver");
  });
});
