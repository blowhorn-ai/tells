const CLIENT_HINT_HIGH_ENTROPY_FIELDS = [
  { field: "architecture", header: "sec-ch-ua-arch", type: "token" },
  { field: "bitness", header: "sec-ch-ua-bitness", type: "token" },
  { field: "model", header: "sec-ch-ua-model", type: "token" },
  { field: "platformVersion", header: "sec-ch-ua-platform-version", type: "token" },
  { field: "wow64", header: "sec-ch-ua-wow64", type: "boolean" }
];

const USER_AGENT_DATA_HIGH_ENTROPY_FIELDS = [
  "architecture",
  "bitness",
  "model",
  "platformVersion",
  "uaFullVersion",
  "wow64"
];

export function parseAcceptLanguage(value) {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim().split(";")[0])
    .filter(Boolean)
    .map(normalizeLanguageTag);
}

export function normalizeBrowserLanguages(languages) {
  if (!Array.isArray(languages)) return [];
  return languages.filter(Boolean).map(normalizeLanguageTag);
}

// The country a language tag names, as an uppercase ISO 3166-1 alpha-2 code, or null when the
// tag carries no country: a bare language ("en"), a numeric UN M.49 region ("es-419"), or a
// private-use tag. A script subtag ("zh-Hant-TW") is skipped, not read as a country.
export function regionFromLanguageTag(tag) {
  if (typeof tag !== "string") return null;
  const subtags = tag.trim().replaceAll("_", "-").split("-").filter(Boolean);
  if (!subtags.length || subtags[0].toLowerCase() === "x") return null;
  for (const subtag of subtags.slice(1)) {
    if (/^[a-z]{2}$/i.test(subtag)) return subtag.toUpperCase();
    if (/^\d{3}$/.test(subtag)) return null;
    if (/^[a-z]{4}$/i.test(subtag)) continue;
    return null;
  }
  return null;
}

export function collectLocaleRegions(tags) {
  const regions = [];
  for (const tag of tags || []) {
    const region = regionFromLanguageTag(tag);
    if (region && !regions.includes(region)) regions.push(region);
  }
  return regions;
}

// The IP country the locale check compares against. Cloudflare's XX (unknown) and T1 (Tor)
// are not countries, so they fall through to the IP intelligence country. Null when neither
// source names a country, which skips the check instead of guessing.
export function ipCountryCode(server) {
  for (const candidate of [server?.cf?.country, server?.ipIntel?.normalized?.country]) {
    if (typeof candidate !== "string") continue;
    const code = candidate.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && code !== "XX" && code !== "T1") return code;
  }
  return null;
}

export function languageListsOverlap(requestLanguages, browserLanguages) {
  return requestLanguages.some((requestLanguage) => {
    const requestBase = requestLanguage.split("-")[0];
    return browserLanguages.some((browserLanguage) => {
      const browserBase = browserLanguage.split("-")[0];
      return requestLanguage === browserLanguage || requestBase === browserBase;
    });
  });
}

export function parseClientHintToken(value) {
  if (!value) return null;
  return String(value).trim().replace(/^"|"$/g, "") || null;
}

export function parseClientHintBoolean(value) {
  const token = parseClientHintToken(value);
  if (token === "?1") return true;
  if (token === "?0") return false;
  return null;
}

export function normalizePlatformLabel(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function collectClientHintHighEntropyMismatches(headers = {}, browserHighEntropy = {}) {
  const mismatches = [];
  if (!browserHighEntropy || typeof browserHighEntropy !== "object") return mismatches;

  for (const item of CLIENT_HINT_HIGH_ENTROPY_FIELDS) {
    const requestValue = item.type === "boolean"
      ? parseClientHintBoolean(headers[item.header])
      : parseClientHintToken(headers[item.header]);
    const browserValue = browserHighEntropy[item.field];
    if (!hasComparableValue(requestValue) || !hasComparableValue(browserValue)) continue;
    if (!sameHighEntropyValue(requestValue, browserValue)) {
      mismatches.push({
        field: item.field,
        requestValue,
        browserValue
      });
    }
  }

  return mismatches;
}

export function collectUserAgentDataHighEntropyMismatches(contexts = {}) {
  const contextEntries = Object.entries(contexts)
    .map(([name, context]) => [name, context?.userAgentData?.highEntropy])
    .filter(([, highEntropy]) => highEntropy && typeof highEntropy === "object");
  if (contextEntries.length < 2) return null;

  const preferredReference = contextEntries.find(([name]) => name === "Window") || contextEntries[0];
  const [reference, referenceHighEntropy] = preferredReference;
  const mismatches = [];

  for (const field of USER_AGENT_DATA_HIGH_ENTROPY_FIELDS) {
    const referenceValue = referenceHighEntropy[field];
    if (!hasComparableValue(referenceValue)) continue;
    for (const [context, highEntropy] of contextEntries) {
      if (context === reference) continue;
      const contextValue = highEntropy[field];
      if (!hasComparableValue(contextValue)) continue;
      if (!sameHighEntropyValue(referenceValue, contextValue)) {
        mismatches.push({
          field,
          context,
          referenceValue,
          contextValue
        });
      }
    }
  }

  return mismatches.length ? { reference, mismatches } : null;
}

function normalizeLanguageTag(value) {
  return String(value).toLowerCase();
}

function hasComparableValue(value) {
  return value !== undefined && value !== null && value !== "";
}

function sameHighEntropyValue(left, right) {
  return normalizeHighEntropyValue(left) === normalizeHighEntropyValue(right);
}

function normalizeHighEntropyValue(value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value).trim().toLowerCase();
}
