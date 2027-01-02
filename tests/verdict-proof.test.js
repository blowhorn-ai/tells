// Intent: when Tells has proof, the verdict states it and names the agent it saw. A low score, or a finding a person
// can set off through an extension or an assistive tool, keeps the hedged wording. The class and score never move.
import { describe, expect, it } from "vitest";
import { DECISIVE_REASON_IDS, scoreReport } from "../src/report-verdict.js";
import { redactForShare, renderSharePage } from "../src/share.js";
import { buildVerdictExplanation } from "../public/checks-view-model.js";
import { PROOF_REASON_IDS } from "../public/verdict-proof.js";
import { verdictWord } from "../public/voice.js";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const run = ({ browser = {}, automation = {}, tells = {} }) =>
  scoreReport({ server: { userAgent: CHROME }, client: { browser: { userAgent: CHROME, ...browser }, automation, tells } });
const muse = { agentMarkers: { scanned: true, found: ["muse-overlay-host"], shadowHosts: 0 } };
const claude = { agentMarkers: { scanned: true, found: [], shadowHosts: 1 } };
const words = (verdict) => verdictWord(verdict.classification, verdict.reasons);

describe("proof is stated as fact", () => {
  it.each([
    ["Muse", { tells: muse }, "This is a bot (Muse)"],
    ["Claude in Chrome", { tells: claude }, "This is a bot (Claude in Chrome)"],
    ["the WebDriver flag", { browser: { webdriver: true } }, "This is a bot"],
    ["a driver's globals", { automation: { present: ["__playwright__binding__"] } }, "This is a bot"],
    ["a driver's document keys", { tells: { documentAutomationKeys: ["$cdc_asdjflasutopfhvcZLmcfl_"] } }, "This is a bot"],
    ["a mouse twist", { tells: { pointer: { twist: 1, zeroPressureDown: 0 } } }, "This is a bot"],
    ["a headless user agent", { browser: { userAgent: CHROME.replace("Chrome/", "HeadlessChrome/") } }, "This is a bot"]
  ])("%s", (_name, client, expected) => {
    const verdict = run(client);
    expect(verdict.classification).toBe("likely_bot");
    expect(words(verdict)).toBe(expected);
    expect(verdict.one_line.startsWith(`${expected}: ${verdict.score}/100, `)).toBe(true);
    expect(buildVerdictExplanation(verdict).ruleText).toMatch(/^This is a bot, because /);
  });

  it("names Muse even when another decisive finding is the one that classified the run", () => {
    const verdict = run({ tells: { ...muse, input: { untrusted: 2 } } });
    expect(verdict.classification_rule).toBe("decisive:synthetic_input");
    expect(words(verdict)).toBe("This is a bot (Muse)");
    expect(buildVerdictExplanation(verdict).ruleText).toContain("A browser agent's own controls are on the page");
  });
});

describe("everything else stays hedged", () => {
  it.each([
    ["clicks from a keyboard-navigation extension", { input: { untrusted: 3 } }],
    ["a WebDriver flag an extension redefined", { webdriver: { definedOn: "navigator", getterNative: false } }],
    ["a WebDriver getter an extension patched", { webdriver: { definedOn: "Navigator.prototype", getterNative: false } }],
    ["a press through a screen reader or voice control", { pointer: { twist: 0, zeroPressureDown: 1 } }]
  ])("%s is decisive but not proof", (_name, tells) => {
    const verdict = run({ tells });
    expect(verdict.classification).toBe("likely_bot");
    expect(verdict.classification_rule).toMatch(/^decisive:/);
    expect(words(verdict)).toBe("Looks like a bot");
    expect(verdict.one_line).toMatch(/^Looks like a bot: /);
    expect(buildVerdictExplanation(verdict).ruleText).toMatch(/^Classified as Looks like a bot because /);
  });

  it("a low score alone never reads as fact, and proof never comes from outside the decisive list", () => {
    expect(verdictWord("likely_bot", [{ id: "ip_tor", severity: "high", points: 45 }])).toBe("Looks like a bot");
    expect(verdictWord("likely_bot")).toBe("Looks like a bot");
    for (const id of PROOF_REASON_IDS) expect(DECISIVE_REASON_IDS.has(id), id).toBe(true);
  });

  it("a pasted report cannot put its own words in the verdict", () => {
    const reasons = [{ id: "agent_page_markers", severity: "high", points: 35, data: { found: ["<b>me</b>"], shadowHosts: "x" } }];
    expect(verdictWord("likely_bot", reasons)).toBe("This is a bot");
  });
});

describe("a shared copy says the same, without naming the agent", () => {
  const page = (verdict) => {
    const record = redactForShare({ schema_version: 1, verdict, server: {}, client: {} }, new Date("2026-12-29T12:00:00Z"));
    expect(JSON.stringify(record)).not.toMatch(/muse/i);
    return { record, html: renderSharePage({ ...record, expires_at: "2027-01-28T12:00:00Z" }) };
  };

  it("states proof, hedges the rest, and leaves copies made before this as they were", () => {
    const proven = page(run({ tells: muse }));
    expect(proven.html).toContain("<h1>This is a bot</h1>");
    expect(page(run({ tells: { input: { untrusted: 1 } } })).html).toContain("<h1>Looks like a bot</h1>");
    const { proven: _absent, ...older } = proven.record;
    expect(renderSharePage({ ...older, expires_at: "2027-01-28T12:00:00Z" })).toContain("<h1>Looks like a bot</h1>");
  });
});
