import { describe, expect, it } from "vitest";
import { collectLocaleRegions, ipCountryCode, regionFromLanguageTag } from "../src/header-consistency.js";
import { lookupIpBlacklist } from "../src/ip-blacklist.js";
import { enrichClientConsistency, scoreReport } from "../src/report-verdict.js";

const DESKTOP_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function consistencyFor({ languages = ["en-US"], language, locale, acceptLanguage, cfCountry, intelCountry } = {}) {
  return enrichClientConsistency(
    { browser: { languages, language, locale }, consistency: {} },
    {
      headers: acceptLanguage ? { "accept-language": acceptLanguage } : {},
      cf: cfCountry ? { country: cfCountry } : {},
      ipIntel: intelCountry ? { normalized: { country: intelCountry } } : undefined
    }
  ).consistency;
}

function reasonIds(server, client) {
  return scoreReport({ server: { userAgent: DESKTOP_UA, ...server }, client }).reasons;
}

describe("language tag regions", () => {
  it("reads the country a tag names and skips tags that name none", () => {
    expect(regionFromLanguageTag("en-US")).toBe("US");
    expect(regionFromLanguageTag("de-DE")).toBe("DE");
    expect(regionFromLanguageTag("zh-Hant-TW")).toBe("TW");
    expect(regionFromLanguageTag("en")).toBeNull();
    expect(regionFromLanguageTag("es-419")).toBeNull();
    expect(regionFromLanguageTag("x-private")).toBeNull();
    expect(regionFromLanguageTag("*")).toBeNull();
    expect(regionFromLanguageTag(null)).toBeNull();
    expect(collectLocaleRegions(["en-US", "en", "de-DE", "en-US"])).toEqual(["US", "DE"]);
  });

  it("treats Cloudflare XX and T1 as unknown and falls back to the provider country", () => {
    expect(ipCountryCode({ cf: { country: "XX" }, ipIntel: { normalized: { country: "de" } } })).toBe("DE");
    expect(ipCountryCode({ cf: { country: "T1" } })).toBeNull();
    expect(ipCountryCode({})).toBeNull();
  });
});

describe("locale against IP country", () => {
  it("does not flag a clean residential browser whose locale matches its IP country", () => {
    const consistency = consistencyFor({ languages: ["en-US", "en"], acceptLanguage: "en-US,en;q=0.9", cfCountry: "US" });
    expect(consistency.localeCountryMismatch).toBeUndefined();
    const reasons = reasonIds({ cf: { country: "US" }, headers: { "accept-language": "en-US" } }, {
      browser: { userAgent: DESKTOP_UA, languages: ["en-US"], webdriver: false, plugins: [{}] },
      consistency,
      behavior: { score: 1 }
    });
    expect(reasons.map((reason) => reason.id)).not.toContain("locale_country_mismatch");
  });

  it("flags language countries that all differ from the IP country, at low weight", () => {
    const consistency = consistencyFor({ languages: ["en-US"], cfCountry: "DE" });
    expect(consistency.localeCountryMismatch).toMatchObject({ ipCountry: "DE", localeRegions: ["US"] });
    const reason = reasonIds({}, {
      browser: { userAgent: DESKTOP_UA, languages: ["en-US"], webdriver: false, plugins: [{}] },
      consistency,
      behavior: { score: 1 }
    }).find((item) => item.id === "locale_country_mismatch");
    expect(reason).toMatchObject({ points: 5, severity: "low" });
  });

  it("passes a multilingual setup that includes the IP country", () => {
    expect(consistencyFor({ languages: ["en-US", "de-DE"], cfCountry: "DE" }).localeCountryMismatch).toBeUndefined();
  });

  it("skips tags with no country and unknown IP countries", () => {
    expect(consistencyFor({ languages: ["en"], cfCountry: "DE" }).localeCountryMismatch).toBeUndefined();
    expect(consistencyFor({ languages: ["es-419"], cfCountry: "MX" }).localeCountryMismatch).toBeUndefined();
    expect(consistencyFor({ languages: ["en-US"] }).localeCountryMismatch).toBeUndefined();
    expect(consistencyFor({ languages: ["en-US"], cfCountry: "XX" }).localeCountryMismatch).toBeUndefined();
  });

  it("reads Accept-Language and the browser locale, and replaces a client-sent value", () => {
    expect(consistencyFor({ languages: ["en"], acceptLanguage: "en-US,en;q=0.9", cfCountry: "US" }).localeCountryMismatch).toBeUndefined();
    expect(consistencyFor({ languages: ["en"], locale: { locale: "fr-FR" }, cfCountry: "DE" }).localeCountryMismatch)
      .toMatchObject({ localeRegions: ["FR"] });

    const forged = enrichClientConsistency(
      { browser: { languages: ["en-US"] }, consistency: { localeCountryMismatch: { ipCountry: "DE", localeRegions: ["US"] } } },
      { cf: { country: "US" } }
    ).consistency;
    expect(forged.localeCountryMismatch).toBeUndefined();
  });
});

function dohResponse(body) {
  return { ok: true, json: async () => body };
}

describe("spam-list lookup", () => {
  it("reports a hit with the list that listed the address", async () => {
    const fetchImpl = async (url) => url.includes("bl.spamcop.net")
      ? dohResponse({ Status: 0, Answer: [{ type: 1, data: "127.0.0.2" }] })
      : dohResponse({ Status: 3 });
    const listed = await lookupIpBlacklist("8.8.8.8", { fetchImpl });
    expect(listed).toMatchObject({ enabled: true, checked: true, listed: true, hits: ["SpamCop"], reason: null });
    expect(listed.lists).toEqual([
      { name: "SpamCop", host: "bl.spamcop.net", status: "listed", returnCodes: ["127.0.0.2"] },
      { name: "PSBL", host: "psbl.surriel.com", status: "not_listed" }
    ]);

    const reason = reasonIds({ ipBlacklist: listed }, undefined).find((item) => item.id === "ip_blacklisted");
    expect(reason).toMatchObject({ points: 8, severity: "low", data: { hits: ["SpamCop"] } });
  });

  it("reads an unlisted address as checked and clean", async () => {
    const result = await lookupIpBlacklist("8.8.4.4", { fetchImpl: async () => dohResponse({ Status: 3 }) });
    expect(result).toMatchObject({ checked: true, listed: false, hits: [] });
    expect(reasonIds({ ipBlacklist: result }, undefined).map((reason) => reason.id)).not.toContain("ip_blacklisted");
  });

  it("never scores a lookup that could not run", async () => {
    const failed = await lookupIpBlacklist("8.8.8.8", { fetchImpl: async () => { throw new Error("offline"); } });
    expect(failed).toMatchObject({ checked: false, listed: false, reason: "Spam-list lookup failed." });
    expect(reasonIds({ ipBlacklist: failed }, undefined).map((reason) => reason.id)).not.toContain("ip_blacklisted");

    let calls = 0;
    const counting = async () => { calls += 1; return dohResponse({ Status: 3 }); };
    expect((await lookupIpBlacklist("192.168.1.20", { fetchImpl: counting })).checked).toBe(false);
    expect((await lookupIpBlacklist("2001:db8::1", { fetchImpl: counting })).checked).toBe(false);
    expect((await lookupIpBlacklist("8.8.8.8", { enabled: false, fetchImpl: counting })).enabled).toBe(false);
    expect(calls).toBe(0);
  });
});
