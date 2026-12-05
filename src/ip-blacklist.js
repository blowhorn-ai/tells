import { fetchWithTimeout } from "./fetch-with-timeout.js";

// Spam-list (DNSBL) hits, kept separate from the IP intelligence abuse flag: a list hit means
// the address was reported as a spam source, which is a different fact from a provider's
// abuse score. Only lists that name an address for sending spam are queried. Lists that name
// an address for being residential or dynamic (Spamhaus PBL, SORBS DUHL) are deliberately
// left out, so a clean residential connection is not flagged for its network type. SpamCop
// listings expire on their own after the last report, and PSBL is a passive spamtrap list:
// both name an address for mail it sent, not for the kind of connection it is.
export const IP_BLACKLISTS = Object.freeze([
  { name: "SpamCop", host: "bl.spamcop.net" },
  { name: "PSBL", host: "psbl.surriel.com" }
]);

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";

// Ranges that are never a public visitor address, so a list query for one says nothing:
// loopback, private, link-local, CGNAT, documentation and benchmarking space, multicast
// and reserved space.
function isNonPublicIpv4(octets) {
  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv4(ip) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || "").trim());
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

async function queryList(reversed, list, fetchImpl) {
  const url = `${DOH_ENDPOINT}?name=${reversed}.${list.host}&type=A`;
  try {
    const res = await fetchImpl(url);
    if (!res?.ok) return { name: list.name, host: list.host, status: "unchecked" };
    const data = await res.json();
    if (data?.Status === 3) return { name: list.name, host: list.host, status: "not_listed" };
    if (data?.Status !== 0) return { name: list.name, host: list.host, status: "unchecked" };
    // Both lists answer a hit with a 127.0.0.x code. Anything else in 127.0.0.0/8 is a
    // list-side error code, not a listing, so it does not count as a hit.
    const returnCodes = (data.Answer || [])
      .filter((answer) => answer?.type === 1 && typeof answer.data === "string" && answer.data.startsWith("127.0.0."))
      .map((answer) => answer.data);
    return returnCodes.length
      ? { name: list.name, host: list.host, status: "listed", returnCodes }
      : { name: list.name, host: list.host, status: "not_listed" };
  } catch (_) {
    return { name: list.name, host: list.host, status: "unchecked" };
  }
}

// A failed or skipped lookup is reported as unchecked, never as a pass and never as a hit.
// fetchImpl is injectable for tests; the default is the Worker's timed fetch.
export async function lookupIpBlacklist(ip, { enabled = true, fetchImpl } = {}) {
  if (!enabled) {
    return { enabled: false, checked: false, listed: false, hits: [], lists: [], reason: "IP blacklist lookup is off." };
  }
  const octets = parseIpv4(ip);
  if (!octets) {
    return { enabled: true, checked: false, listed: false, hits: [], lists: [], reason: "Only IPv4 addresses are checked against the spam lists." };
  }
  if (isNonPublicIpv4(octets)) {
    return { enabled: true, checked: false, listed: false, hits: [], lists: [], reason: "Private or reserved addresses are not checked against the spam lists." };
  }

  const query = fetchImpl || ((url) => fetchWithTimeout(url, { headers: { accept: "application/dns-json" } }, 2500));
  const reversed = [...octets].reverse().join(".");
  const lists = await Promise.all(IP_BLACKLISTS.map((list) => queryList(reversed, list, query)));
  const hits = lists.filter((list) => list.status === "listed").map((list) => list.name);
  const checked = lists.some((list) => list.status !== "unchecked");
  return {
    enabled: true,
    checked,
    listed: hits.length > 0,
    hits,
    lists,
    reason: checked ? null : "Spam-list lookup failed."
  };
}
