import { ipCountryCode } from "./header-consistency.js";
import { lookupIpIntel } from "./ip-intelligence.js";

// Public DNS services answer from anycast sites that are often not in the visitor's country, so a resolver run by
// one of them says nothing about where the visitor is. The label is matched against the network name that the
// Worker's own lookup returns for the resolver address, and against the label the page's reading carried.
const PUBLIC_RESOLVER_PATTERN = /\b(google|cloudflare|quad9|opendns|cisco umbrella|adguard|nextdns|cleanbrowsing|control ?d|mullvad|comodo)\b/i;

export function isIpLiteral(value) {
  if (typeof value !== "string" || value.length > 45) return false;
  const v4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) return v4.slice(1).every((octet) => Number(octet) <= 255);
  return value.includes(":") && /^[0-9a-f:.]+$/i.test(value);
}

// Pure rule. Null means the readings cannot support a statement (a missing country is not a match).
export function classifyDnsResolver({ resolverIp, exitIp, resolverCountry, exitCountry, resolverLabel }) {
  if (resolverIp && exitIp && resolverIp === exitIp) return "same_address";
  if (PUBLIC_RESOLVER_PATTERN.test(resolverLabel || "")) return "public_resolver";
  if (!resolverCountry || !exitCountry) return null;
  return resolverCountry === exitCountry ? "same_country" : "different_country";
}

function normalizedCountry(value) {
  return ipCountryCode({ cf: { country: value } });
}

let namesToCodes = null;

// ipapi.is without a key answers with a country name ("United States") and no country code. Names are matched
// against the runtime's English region names; a name that does not match (a spelling the runtime does not use)
// gives null, so the reading stays unchecked rather than reading as a mismatch.
function countryCodeFromName(name) {
  if (typeof name !== "string" || !name.trim()) return null;
  if (!namesToCodes) {
    namesToCodes = new Map();
    const display = new Intl.DisplayNames(["en"], { type: "region" });
    for (let a = 65; a <= 90; a += 1) {
      for (let b = 65; b <= 90; b += 1) {
        const code = String.fromCharCode(a, b);
        const label = display.of(code);
        if (label && label !== code) namesToCodes.set(label.toLowerCase(), code);
      }
    }
  }
  return namesToCodes.get(name.trim().toLowerCase()) || null;
}

// Reads the resolver the page reported (client.network.dnsResolver), looks the resolver's country up with the
// same IP-intelligence provider the request address uses, and derives the verdict input in the Worker. Whatever
// dnsResolver fields the page put in consistency are dropped first: the page's claim is never an input.
export async function withDnsResolverCheck(client, server, env, lookup = lookupIpIntel) {
  if (!client || typeof client !== "object") return client;
  const { dnsResolver: _claimed, dnsResolverMismatch: _claimedMismatch, ...consistency } = client.consistency || {};
  const reading = client.network?.dnsResolver;
  const resolverIp = isIpLiteral(reading?.resolverIp) ? reading.resolverIp : null;
  if (!resolverIp) return { ...client, consistency };

  const exitCountry = ipCountryCode(server) || countryCodeFromName(server?.ipIntel?.raw?.country);
  const provider = String(env?.IP_INTEL_PROVIDER || "ipapi").toLowerCase();
  const sameAddress = resolverIp === server?.ip;
  const labelled = PUBLIC_RESOLVER_PATTERN.test(String(reading.label || ""));
  // A lookup only matters when the first two rules cannot already answer.
  const intel = sameAddress || labelled ? null : await lookup(resolverIp, server?.userAgent, env, provider);
  const resolverLabel = [reading.label, intel?.normalized?.providerName].filter((part) => typeof part === "string").join(" ");
  const resolverCountry = normalizedCountry(intel?.normalized?.country) || countryCodeFromName(intel?.raw?.country);
  const status = classifyDnsResolver({ resolverIp, exitIp: server?.ip, resolverCountry, exitCountry, resolverLabel });
  if (!status) return { ...client, consistency };

  const result = { status, resolverIp, resolverCountry, exitCountry };
  return {
    ...client,
    consistency: {
      ...consistency,
      dnsResolver: result,
      ...(status === "different_country" ? { dnsResolverMismatch: result } : {})
    }
  };
}
