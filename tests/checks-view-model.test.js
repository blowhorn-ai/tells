import { describe, expect, it } from "vitest";
import { buildCheckRows, buildVerdictExplanation, buildVerdictGroupLines, describeUserAgent, REASON_PLAIN, reasonHeadline } from "../public/checks-view-model.js";
import { INTERACTION_CHECK_IDS } from "../public/interaction-checks.js";
import { buildWorkerConsistencyRows } from "../public/report-view-model.js";
import Ajv2020 from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { collectServer, normalizeCloudflareBotManagement } from "../src/server-signals.js";
import { deriveInteraction, REASON_IDS, scoreInteraction, scoreReport } from "../src/report-verdict.js";
import { buildInteractionReport } from "../public/collect-interaction.js";
import { humanLike, scriptedElementClick } from "./fixtures/interaction-events.js";
import { knownGoodBrowserReports } from "./e2e/fixtures/known-good-browsers.js";

const goodClient = knownGoodBrowserReports[0].client;
const goodHeaders = knownGoodBrowserReports[0].headers;

function report({ server = {}, client = goodClient, reasons = [] } = {}) {
  return {
    server: {
      userAgent: goodHeaders["user-agent"],
      headers: goodHeaders,
      cf: { httpProtocol: "HTTP/2", asOrganization: "Comcast Cable Communications", tlsVersion: "TLSv1.3", clientTcpRtt: 21 },
      datacenterHeuristic: { isLikelyDatacenter: false, organization: "Comcast Cable Communications" },
      proxyHeaders: {},
      ipIntel: { enabled: true, normalized: { isVpn: false, isProxy: false, isTor: false, isDatacenter: false } },
      ...server
    },
    client,
    verdict: { reasons }
  };
}

const loadSchema = (name) => JSON.parse(readFileSync(new URL(`../schemas/${name}`, import.meta.url), "utf8"));
const ajv = new Ajv2020({ allErrors: true });
const validateRow = ajv.compile(loadSchema("check-row.schema.json"));
const validateBotManagement = ajv.compile(loadSchema("cloudflare-bot-management.schema.json"));

const placeholderBotManagement = { available: true, score: 99, verifiedBot: false, signedAgent: null, staticResource: false, ja3Hash: null, ja4: null, detectionIds: {}, jsDetection: { passed: false } };
const realBotManagement = { ...placeholderBotManagement, score: 87, signedAgent: false, ja3Hash: "e7d705a3286e19ea42f587b344ee6865", ja4: "t13d1516h2_8daaf6152771_02713d6af862" };

function byName(rows) {
  return Object.fromEntries(rows.map((row) => [row.name, row]));
}

describe("check rows", () => {
  it("states what was observed, not that a check ran", () => {
    const rows = byName(buildCheckRows(report()));
    expect(rows["Browser data"].result).toMatch(/^webdriver: false · \d+ plugins? · \d+ threads · screen \d+×\d+$/);
    expect(rows["Request profile"].result).toMatch(/^Chrome \d+ on macOS · HTTP\/2 · \d+ headers$/);
    expect(rows["Datacenter pattern"].result).toBe("Comcast Cable Communications: not a hosting name");
    expect(rows["VPN / proxy / Tor intelligence"].result).toBe("no VPN, proxy, Tor or hosting flags");
    expect(rows["Proxy indicators"].result).toBe("no forwarding headers");
    expect(rows["Remote-control tells"].result).toBe("no driver globals · native webdriver getter · no foreign overlay");
    expect(rows["Latency"].result).toContain("TCP 21 ms");
    expect(rows["Interaction"].result).toBe("not taken");
    for (const row of Object.values(rows)) expect(row.result).not.toMatch(/^(checked|recorded)$/i);
  });

  it("gives every row a symbol and an accessible label", () => {
    for (const row of buildCheckRows(report())) {
      expect(["pass", "warn", "fail", "na"]).toContain(row.status);
      expect(row.symbol).toMatch(/^[✓!✕–]$/);
      expect(row.label.length).toBeGreaterThan(2);
    }
  });

  it("fails a row on a high-severity reason and shows the finding", () => {
    const rows = byName(buildCheckRows(report({
      client: { ...goodClient, browser: { ...goodClient.browser, webdriver: true } },
      reasons: [
        { id: "navigator_webdriver", severity: "high", message: "navigator.webdriver is true." },
        { id: "notification_permission_default_state", severity: "low", message: "Notification permission is default." }
      ]
    })));
    expect(rows["Browser data"]).toMatchObject({ status: "fail", symbol: "✕", label: "Fail", finding: "navigator.webdriver is true. (+1 more)" });
    expect(rows["Browser data"].result).toMatch(/^webdriver: true/);
    expect(rows["Request profile"].status).toBe("pass");
  });

  it("warns on a medium reason", () => {
    const rows = byName(buildCheckRows(report({ reasons: [{ id: "timezone_mismatch", severity: "medium", message: "Timezone differs." }] })));
    expect(rows["Request profile"]).toMatchObject({ status: "warn", label: "Warning", finding: "Timezone differs." });
  });

  it("names only the extra forwarding headers the server flagged", () => {
    const rows = byName(buildCheckRows(report({
      server: { proxyHeaders: { "x-real-ip": "203.0.113.4", via: "1.1 squid" } },
      reasons: [{ id: "proxy_headers", severity: "medium", message: "Extra proxy headers.", data: { via: "1.1 squid" } }]
    })));
    expect(rows["Proxy indicators"]).toMatchObject({ status: "warn", result: "extra forwarding headers: via" });
  });

  it("marks checks with no data as not available, with the reason", () => {
    const rows = byName(buildCheckRows(report({ client: goodClient, server: { ipIntel: { enabled: false } } })));
    expect(rows["VPN / proxy / Tor intelligence"]).toMatchObject({ status: "na", label: "Not available", result: "lookup off" });
    expect(rows["Interaction"]).toMatchObject({ status: "na", result: "not taken" });
  });

  it("lists flagged network types", () => {
    const rows = byName(buildCheckRows(report({
      server: { ipIntel: { enabled: true, normalized: { isVpn: true, isDatacenter: true } } },
      reasons: [{ id: "ip_vpn", severity: "high", message: "IP is a VPN exit." }]
    })));
    expect(rows["VPN / proxy / Tor intelligence"]).toMatchObject({ status: "fail", result: "flagged: VPN, hosting" });
  });

  it("works for a server-only report with no browser data", () => {
    const rows = byName(buildCheckRows(report({ client: null })));
    expect(rows["Browser data"].status).toBe("na");
    expect(rows["Request profile"].status).toBe("pass");
  });
});

describe("Managed bot score and TLS fingerprint", () => {
  it("normalizes Cloudflare placeholder data to unavailable", () => {
    expect(normalizeCloudflareBotManagement(placeholderBotManagement)).toEqual({ available: false });
    expect(normalizeCloudflareBotManagement(undefined)).toEqual({ available: false });
  });

  it("keeps real Bot Management data with its score", () => {
    const bot = normalizeCloudflareBotManagement(realBotManagement);
    expect(bot).toMatchObject({ available: true, score: 87, signedAgent: false, ja4: realBotManagement.ja4 });
    expect(validateBotManagement(bot)).toBe(true);
    expect(validateBotManagement(normalizeCloudflareBotManagement(placeholderBotManagement))).toBe(true);
    expect(validateBotManagement({ available: true, score: 99 })).toBe(false);
  });

  it("leaves both rows out when Bot Management is absent, as on the production zone", () => {
    for (const bot of [normalizeCloudflareBotManagement(placeholderBotManagement), normalizeCloudflareBotManagement(undefined), undefined]) {
      const rows = byName(buildCheckRows(report({ server: { cloudflareBotManagement: bot } })));
      expect(rows["Managed bot score"]).toBeUndefined();
      expect(rows["TLS fingerprint"]).toBeUndefined();
      expect(rows["Request profile"]).toBeDefined();
    }
  });

  it("passes and fails with real data as before", () => {
    const server = { cloudflareBotManagement: normalizeCloudflareBotManagement(realBotManagement) };
    let rows = byName(buildCheckRows(report({ server })));
    expect(rows["Managed bot score"]).toMatchObject({ status: "pass", result: "score 87 of 99" });
    expect(rows["TLS fingerprint"]).toMatchObject({ status: "pass", result: `TLSv1.3 · JA4 ${realBotManagement.ja4}` });
    rows = byName(buildCheckRows(report({ server, reasons: [{ id: "managed_bot_score_low", severity: "high", message: "Managed bot score is below 30." }] })));
    expect(rows["Managed bot score"].status).toBe("fail");
  });

  it("validates every row against the check-row schema", () => {
    const cases = [
      ...knownGoodBrowserReports.map((entry) => report({ client: entry.client })),
      report({ server: { cloudflareBotManagement: { available: false } } }),
      report({ server: { cloudflareBotManagement: normalizeCloudflareBotManagement(realBotManagement) } }),
      report({ client: null })
    ];
    for (const entry of cases) {
      for (const row of buildCheckRows(entry)) expect(validateRow(row), JSON.stringify([row, validateRow.errors])).toBe(true);
    }
    const [sample] = buildCheckRows(report());
    expect(validateRow({ ...sample, status: "maybe" })).toBe(false);
    expect(validateRow({ ...sample, extra: 1 })).toBe(false);
  });
});

describe("Worker consistency on a clean browser", () => {
  const cleanWorkers = (webdriver) => ({
    webWorker: { ...goodClient.workers.webWorker, webdriver: null },
    iframe: { ...goodClient.workers.iframe, webdriver },
    serviceWorker: { ...goodClient.workers.serviceWorker, webdriver: undefined }
  });

  it("does not warn when only the workers lack navigator.webdriver", () => {
    const client = { ...goodClient, browser: { ...goodClient.browser, webdriver: false }, workers: cleanWorkers(false) };
    const webdriverRow = buildWorkerConsistencyRows({ client }).find((row) => row.label === "WebDriver");
    expect(webdriverRow.status).not.toBe("differs");
    expect(webdriverRow.values).toMatchObject({ Window: "false", Iframe: "false", "Web Worker": "not exposed", "Service Worker": "not exposed" });
    expect(byName(buildCheckRows(report({ client })))["Worker consistency"].status).toBe("pass");
  });

  it("keeps n/a for a service worker that was unsupported or errored", () => {
    for (const serviceWorker of [{ supported: false }, { error: "timeout" }]) {
      const client = { ...goodClient, browser: { ...goodClient.browser, webdriver: false }, workers: { ...cleanWorkers(false), serviceWorker } };
      const webdriverRow = buildWorkerConsistencyRows({ client }).find((row) => row.label === "WebDriver");
      expect(webdriverRow.values["Service Worker"]).toBe("n/a");
      expect(webdriverRow.values["Web Worker"]).toBe("not exposed");
    }
  });

  it("still warns when window and iframe disagree", () => {
    const client = { ...goodClient, browser: { ...goodClient.browser, webdriver: false }, workers: cleanWorkers(true) };
    const webdriverRow = buildWorkerConsistencyRows({ client }).find((row) => row.label === "WebDriver");
    expect(webdriverRow.status).toBe("differs");
    expect(byName(buildCheckRows(report({ client })))["Worker consistency"].status).toBe("warn");
  });
});

describe("User-Agent description", () => {
  it("names the browser, version and system", () => {
    expect(describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("Safari 18 on iOS");
    expect(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0")).toBe("Edge 155 on Windows");
    expect(describeUserAgent("curl/8.7.1")).toBe("curl");
    expect(describeUserAgent("")).toBe("no User-Agent");
  });
});

describe("Interaction row", () => {
  const server = { ...report().server };
  const scoredWith = (interaction) => {
    const client = { ...goodClient, interaction };
    const verdict = scoreReport({ server, client });
    return byName(buildCheckRows({ server, client, verdict }));
  };
  const reportFrom = ({ events, task }) => buildInteractionReport(events, task);

  it("is not taken until the test is completed", () => {
    expect(scoredWith(reportFrom({ events: [], task: { startMs: null, endMs: null, completed: false, valueMatches: false, valueSetterNative: null, fullscreen: false } })).Interaction)
      .toMatchObject({ name: "Interaction", slug: "interaction", status: "na", result: "not taken" });
  });

  it("passes a person-like run and says how long it took and what was judged", () => {
    const row = scoredWith(reportFrom(humanLike()))["Interaction"];
    expect(row).toMatchObject({ status: "pass", label: "Pass", slug: "interaction", summary: "Typing and clicks look human" });
    expect(row.result).toMatch(/^\d+\.\d s from Start to Submit · 15 of 15 checks judged$/);
  });

  it("warns, never fails, on script-made input while the checks are uncalibrated", () => {
    const rows = scoredWith(reportFrom(scriptedElementClick()));
    expect(rows["Interaction"].status).toBe("warn");
    expect(rows["Interaction"].finding).toMatch(/^Interaction test: /);
    expect(rows["Interaction"].summary).not.toMatch(/^Interaction test: /);
    expect(rows["Interaction"].status).not.toBe("fail");
  });

  it("is not taken when the test is completed but no check was judged, or there are no checks", () => {
    const judged = reportFrom(humanLike());
    const allNotJudged = { ...judged, checks: judged.checks.map((check) => ({ ...check, status: "na", observed: "not judged" })) };
    expect(scoredWith(allNotJudged).Interaction).toMatchObject({ status: "na", label: "Not available", result: "not taken" });
    expect(scoredWith({ ...judged, checks: [] }).Interaction).toMatchObject({ status: "na", result: "not taken" });
  });

  it("shows an unreadable interaction report as a warning, not as a test not taken", () => {
    const row = scoredWith({ version: "not-a-report" })["Interaction"];
    expect(row).toMatchObject({ status: "warn", summary: "Interaction report could not be read" });
    expect(validateRow(row), JSON.stringify(validateRow.errors)).toBe(true);
  });

  it("validates its row against the check-row schema in every state", () => {
    for (const interaction of [undefined, reportFrom(humanLike()), reportFrom(scriptedElementClick())]) {
      const row = scoredWith(interaction)["Interaction"];
      expect(validateRow(row), JSON.stringify(validateRow.errors)).toBe(true);
    }
  });
});

describe("verdict card fields", () => {
  it("groups every row under automation, behavior or fingerprint", () => {
    const groups = Object.fromEntries(buildCheckRows(report()).map((row) => [row.name, row.group]));
    expect(groups).toMatchObject({
      "Browser data": "automation",
      "Remote-control tells": "automation",
      "Behavioural classification": "behavior",
      "Interaction": "behavior",
      "Request profile": "fingerprint",
      "Worker consistency": "fingerprint"
    });
    for (const group of Object.values(groups)) expect(["automation", "behavior", "fingerprint"]).toContain(group);
  });

  it("says a passing check in plain words, and keeps the raw value as result", () => {
    const row = byName(buildCheckRows(report()))["Browser data"];
    expect(row).toMatchObject({ status: "pass", summary: "WebDriver not detected" });
    expect(row.result).toMatch(/^webdriver: false/);
    const extensions = { ...goodClient, surfaces: { extensions: { enabled: true, detectedCount: 1, checked: 10 } } };
    expect(byName(buildCheckRows(report({ client: extensions })))["Fingerprint surfaces"]).toMatchObject({ status: "pass", summary: "1 of 10 extensions visible" });
    const safari = { ...goodClient, surfaces: { extensions: { enabled: true, detectedCount: 0, checked: 0, idProbing: "unsupported" } } };
    expect(byName(buildCheckRows(report({ client: safari })))["Fingerprint surfaces"].summary).toBe("Extension ids are not probed in this browser");
    const detailed = {
      ...goodClient,
      surfaces: {
        extensions: {
          enabled: true,
          method: "both",
          idProbing: "ran",
          browserFamily: "chromium",
          catalog_version: "1.0.1",
          detectedCount: 1,
          checked: 10,
          budgetSkipped: 0,
          results: [{ name: "1Password", detected: true, category: "password_manager", kind: "fetch" }]
        }
      }
    };
    const detailedSummary = byName(buildCheckRows(report({ client: detailed })))["Fingerprint surfaces"].summary;
    expect(detailedSummary).toContain("ID probes and side effects");
    expect(detailedSummary).toContain("1 of 10 named extensions visible");
    expect(detailedSummary).toContain("A password manager is present, which is typical of real users.");
    const safariDetail = {
      ...goodClient,
      surfaces: {
        extensions: {
          enabled: true,
          method: "id_free",
          idProbing: "unsupported",
          browserFamily: "safari",
          detectedCount: 0,
          checked: 0
        }
      }
    };
    expect(byName(buildCheckRows(report({ client: safariDetail })))["Fingerprint surfaces"].summary)
      .toBe("Side effects only: Safari cannot be ID-probed.");
  });

  it("summarises a flagged check in plain words and keeps the server message as the finding", () => {
    const row = byName(buildCheckRows(report({
      client: { ...goodClient, browser: { ...goodClient.browser, webdriver: true } },
      reasons: [{ id: "navigator_webdriver", severity: "high", message: "navigator.webdriver is true." }]
    })))["Browser data"];
    expect(row).toMatchObject({ status: "fail", summary: "WebDriver detected", finding: "navigator.webdriver is true." });
    expect(row.summary).not.toMatch(/navigator\./);
  });

  it("never puts a raw API name in a summary, for any reason the scoring code can emit", () => {
    const rawApi = /navigator\.|window\.|document\.|performance\.|Function\.|isTrusted|\.prototype/;
    for (const [id, phrase] of Object.entries(REASON_PLAIN)) expect(phrase, id).not.toMatch(rawApi);
  });

  it("has a plain phrase for exactly the reasons the scoring code registers", () => {
    expect(Object.keys(REASON_PLAIN).sort()).toEqual([...REASON_IDS].sort());
  });

  it("refuses to score a reason that is not registered", () => {
    const headerSignals = { reasons: [{ id: "not_registered", severity: "low", message: "Unregistered." }] };
    expect(() => scoreReport({ server: { userAgent: "x", headerSignals }, client: {} })).toThrow(/not_registered/);
  });

  it("can reach every registered reason, and emits no other", async () => {
    const emitted = new Set();
    const score = (server, client) => {
      for (const reason of scoreReport({ server, client }).reasons) emitted.add(reason.id);
    };
    // Header reasons come from the Worker's own request reader, then re-score through scoreReport.
    const requests = [
      {},
      { "user-agent": "Mozilla/5.0 HeadlessChrome/120.0" },
      { "user-agent": "Mozilla/5.0 Chrome/120.0 Safari/537.36", "content-length": "12" },
      { "user-agent": "curl/8.4.0" }
    ];
    for (const headers of requests) {
      score(await collectServer(new Request("https://tells.test/api/report", { method: "POST", headers }), { IP_INTEL_PROVIDER: "none" }), {});
    }
    score({}, { browser: { userAgentData: { platform: "macOS", highEntropy: { architecture: "arm" } } }, fingerprints: { webgpu: { adapterInfo: { vendor: "intel" } } } });
    const flagged = { reason: "test" };
    const heap = { supported: true, usedJSHeapSize: 0, totalJSHeapSize: 0, jsHeapSizeLimit: 0, usedRatio: 2 };
    score({
      userAgent: "",
      proxyHeaders: { via: "1.1 proxy" },
      datacenterHeuristic: { isLikelyDatacenter: true },
      ipIntel: { normalized: { isTor: true, isProxy: true, isVpn: true, isDatacenter: true, isAbuser: true, isCrawler: true, fraudScore: 90 } },
      ipBlacklist: { enabled: true, checked: true, listed: true, hits: ["SpamCop"], lists: [], reason: null },
      cloudflareBotManagement: { available: true, score: 10, verifiedBot: false },
      cf: { clientTcpRtt: 10 }
    }, {
      browser: {
        webdriver: true,
        userAgent: "Mozilla/5.0 HeadlessChrome/120.0",
        plugins: [],
        prototypeChecks: { nativeGetterFailures: ["webdriver"] },
        pluginsConsistency: { referenceMismatch: true },
        permissions: { notifications: { state: "default", permission: "default" } },
        screen: { innerWidth: 800, innerHeight: 600, outerWidth: 0, outerHeight: 0 },
        doNotTrack: "1"
      },
      automation: { present: ["__nightmare"], cdpSerializationSignal: true },
      tells: {
        webdriver: { definedOn: "navigator" },
        nativeFunctions: { functionToString: false },
        documentAutomationKeys: ["$cdc_asdjflasutopfhvcZLmcfl_"],
        input: { untrusted: 1, trustedWhileHidden: 1 },
        agentMarkers: { scanned: true, found: ["claude-agent-stop-button"] },
        pointer: { twist: 1, zeroPressureDown: 1 },
        honeypot: 1
      },
      consistency: Object.fromEntries([
        "uaPlatformMismatch", "workerPlatformMismatch", "iframePlatformMismatch", "timezoneMismatch", "localeCountryMismatch", "screenViewportImpossible",
        "userAgentMismatch", "acceptLanguageMismatch", "clientHintPlatformMismatch", "clientHintMobileMismatch",
        "clientHintHighEntropyMismatch", "userAgentDataHighEntropyMismatch", "mobileTouchMismatch"
      ].map((key) => [key, flagged])),
      fingerprints: {
        webgl: { supported: false },
        canvas: { error: "blocked" },
        stability: {
          canvas: { reads: 3, distinct: 1, workerMatch: false, iframeMatch: true, controlAltered: false, classification: "stable" },
          audio: { reads: 3, distinct: 3, workerMatch: null, iframeMatch: false, controlAltered: null, classification: "stable" }
        }
      },
      network: { webrtc: { publicIpLeakDifferentFromServer: true }, ping: { medianMs: 900, memorySamples: [heap] } },
      trackerBlocking: { thirdPartyCookies: { status: "blocked" } },
      behavior: {
        score: 0.1,
        summary: {
          elapsedMs: 5000,
          eventCounts: {},
          pointerMoveSamples: 0,
          pointerDistance: 0,
          pointerSpeedStdDev: 0,
          rafStdDev: 0
        },
        recentEvents: []
      },
      interaction: { version: "not-a-report" }
    });
    // The other side of each either/or branch above.
    score({ userAgent: "x", cloudflareBotManagement: { available: true, score: 40, verifiedBot: false } }, {
      browser: { userAgent: "Mozilla/5.0 Chrome/120.0", plugins: [{}], pluginsConsistency: { itemOverflowMatchesFirst: false }, permissions: { notifications: { state: "prompt", permission: "denied" } } },
      tells: {
        webdriver: { getterNative: false },
        input: { trustedWithoutFocus: 1 },
        prototypeLies: {
          page: { functionToString: true, getters: { webdriver: true, languages: true, plugins: true } },
          iframe: { functionToString: true, getters: { webdriver: true, languages: false, plugins: true } },
          worker: { functionToString: true, getters: { webdriver: true, languages: true, plugins: null } }
        }
      },
      behavior: {
        score: 0.4,
        summary: {
          elapsedMs: 5000,
          eventCounts: { keydown: 1 },
          pointerMoveSamples: 0,
          pointerDistance: 0,
          pointerSpeedStdDev: 0,
          rafStdDev: 0
        },
        recentEvents: [{ type: "keydown", t: 620 }]
      }
    });
    score({ userAgent: "x", cloudflareBotManagement: { available: true, score: 99, verifiedBot: true } }, {});
    // Observed input that still scores under 0.25: a 100ms run with one key press.
    // A no-input run over 3.5s reports behavior_no_input instead, so this short run is
    // the probe that reaches behavior_score_low.
    score({ userAgent: "x" }, {
      browser: { userAgent: "Mozilla/5.0 Chrome/120.0" },
      behavior: {
        score: 0.9,
        summary: {
          elapsedMs: 100,
          eventCounts: { keydown: 1 },
          pointerMoveSamples: 0,
          pointerDistance: 0,
          pointerSpeedStdDev: 0,
          rafStdDev: 0
        },
        recentEvents: [{ type: "keydown", t: 50 }]
      }
    });
    // A resolver in another country than the request, as the Worker derives it from the page's reading.
    score({ userAgent: "x" }, { consistency: { dnsResolverMismatch: { status: "different_country", resolverCountry: "DE", exitCountry: "US" } } });
    // A Mac Chrome page one infobar short at load, then a bar that opens during the visit.
    score({ userAgent: "x" }, {
      browser: { userAgent: "Mozilla/5.0 Chrome/158.0", userAgentData: { brands: [{ brand: "Google Chrome", version: "158" }], platform: "macOS", mobile: false } },
      surfaces: {
        windowGeometry: {
          samples: [
            { t: 0, outerWidth: 1470, outerHeight: 838, innerWidth: 1470, innerHeight: 695, devicePixelRatio: 2 },
            { t: 800, outerWidth: 1470, outerHeight: 838, innerWidth: 1470, innerHeight: 751, devicePixelRatio: 2 },
            { t: 1600, outerWidth: 1470, outerHeight: 838, innerWidth: 1470, innerHeight: 695, devicePixelRatio: 2 }
          ],
          dropped: 0
        },
        // A foreign take-control overlay over the same visit.
        takeoverOverlay: {
          scanned: true,
          candidates: [{ tag: "div", position: "fixed", coverageWidth: 1, coverageHeight: 1, hitTestBlocked: true, addedAfterLoad: true, extensionUrl: false, pageOwn: false, t: 1200 }]
        }
      }
    });
    // Every interaction check the Worker derives is scored under its own id when it fails.
    const { events, task } = scriptedElementClick();
    const derived = deriveInteraction(buildInteractionReport(events, task));
    scoreInteraction({ ...derived, checks: derived.checks.map((check) => ({ ...check, status: "fail" })) }, (points, id) => emitted.add(id));
    for (const id of INTERACTION_CHECK_IDS) expect(emitted, id).toContain(id);

    expect([...emitted].sort()).toEqual([...REASON_IDS].sort());
  });

  it("heads every Top signals entry with a plain phrase, falling back to the check name", () => {
    expect(reasonHeadline("navigator_webdriver")).toBe("WebDriver detected");
    expect(reasonHeadline("automation_user_agent")).toBe("Browser identity names an automation tool");
    expect(reasonHeadline("not_a_known_reason")).toBe("Other finding");
    for (const id of Object.keys(REASON_PLAIN)) expect(reasonHeadline(id), id).not.toMatch(/_/);
  });

  it("says in a sentence why a check did not run, and keeps the short reason as result", () => {
    const rows = byName(buildCheckRows(report({ client: null, server: { ipIntel: { enabled: false }, cloudflareBotManagement: { available: false } } })));
    expect(rows["VPN / proxy / Tor intelligence"]).toMatchObject({ status: "na", summary: "IP reputation lookup is off", result: "lookup off" });
    expect(rows["Managed bot score"]).toBeUndefined();
    expect(rows["TLS fingerprint"]).toBeUndefined();
    expect(rows["Browser data"]).toMatchObject({ status: "na", summary: "Not collected in this run", result: "not collected" });
    expect(rows["Interaction"]).toMatchObject({ status: "na", summary: "Interaction test not taken", result: "not taken" });
  });

  it("writes every summary as a plain sentence: capitalised, no raw API name, no raw value", () => {
    const rawApi = /navigator\.|window\.|document\.|performance\.|Function\.|isTrusted|\.prototype|webdriver:|JA[34] [a-z0-9]/;
    const cases = [
      report(),
      report({ client: null, server: { ipIntel: { enabled: false } } }),
      report({ server: { ipIntel: { error: "timeout", enabled: true } } }),
      report({
        client: { ...goodClient, browser: { ...goodClient.browser, webdriver: true } },
        reasons: [
          { id: "navigator_webdriver", severity: "high", message: "navigator.webdriver is true." },
          { id: "client_headless_user_agent", severity: "high", message: "HeadlessChrome in navigator.userAgent." },
          { id: "timezone_mismatch", severity: "medium", message: "Intl timezone differs." }
        ]
      })
    ];
    for (const entry of cases) {
      const rows = buildCheckRows(entry);
      for (const row of rows) {
        expect(row.summary, row.name).toMatch(/^[A-Z0-9]/);
        expect(row.summary, row.name).not.toMatch(rawApi);
      }
      for (const line of buildVerdictGroupLines(rows)) expect(line.sentence, line.key).not.toMatch(rawApi);
    }
  });

  it("says WebDriver detected on a passing row whose flag is set", () => {
    const client = { ...goodClient, browser: { ...goodClient.browser, webdriver: true } };
    expect(byName(buildCheckRows(report({ client })))["Browser data"]).toMatchObject({ status: "pass", summary: "WebDriver detected" });
  });

  it("gives every row a non-empty plain summary", () => {
    for (const row of buildCheckRows(report())) expect(row.summary.trim().length).toBeGreaterThan(0);
  });

  it("maps each classification to one verdict word", async () => {
    const { verdictWord } = await import("../public/voice.js");
    expect(verdictWord("likely_human")).toBe("Looks human");
    expect(verdictWord("suspicious")).toBe("Hard to tell");
    expect(verdictWord("likely_bot")).toBe("Looks like a bot");
    expect(verdictWord("pending")).toBe("In progress");
    expect(verdictWord("failed")).toBe("Not scored");
    expect(verdictWord(undefined)).toBe("In progress");
  });
});

describe("verdict group lines", () => {
  const lineFor = (rows) => Object.fromEntries(buildVerdictGroupLines(rows).map((line) => [line.key, line]));
  const row = (name, group, status, summary) => ({ name, group, status, summary, ...{ pass: { symbol: "✓", label: "Pass" }, warn: { symbol: "!", label: "Warning" }, fail: { symbol: "✕", label: "Fail" }, na: { symbol: "–", label: "Not available" } }[status] });

  it("returns the three groups in display order, each with an anchor into the checks list", () => {
    const lines = buildVerdictGroupLines(buildCheckRows(report()));
    expect(lines.map((line) => line.key)).toEqual(["automation", "behavior", "fingerprint"]);
    expect(lines.map((line) => line.anchor)).toEqual(["checks-automation", "checks-behavior", "checks-fingerprint"]);
    expect(lines.map((line) => line.label)).toEqual(["Automation flags", "Behavior", "Fingerprint consistency"]);
  });

  it("says no automation flags when the automation rows pass", () => {
    const lines = lineFor([row("Browser data", "automation", "pass", "WebDriver not detected"), row("Remote-control tells", "automation", "pass", "No remote-control tells found")]);
    expect(lines.automation).toMatchObject({ status: "pass", symbol: "✓", statusLabel: "Pass", sentence: "none found" });
  });

  it("names a single automation flag on its own", () => {
    const lines = lineFor([row("Browser data", "automation", "fail", "WebDriver detected"), row("Managed bot score", "automation", "pass", "Cloudflare bot score is not low")]);
    expect(lines.automation).toMatchObject({ status: "fail", symbol: "✕", sentence: "WebDriver detected" });
  });

  it("lists several automation flags without a count, later ones in lower case unless a name", () => {
    const lines = lineFor([
      row("Browser data", "automation", "fail", "WebDriver detected"),
      row("Browser data 2", "automation", "fail", "Headless browser detected"),
      row("Remote-control tells", "automation", "warn", "WebDriver flag patched"),
      row("Managed bot score", "automation", "pass", "Cloudflare bot score is not low")
    ]);
    expect(lines.automation).toMatchObject({ status: "fail", symbol: "✕", sentence: "WebDriver detected, headless browser detected, WebDriver flag patched" });
  });

  it("uses the first clean behaviour sentence when nothing is flagged, and the concern when something is", () => {
    expect(lineFor([row("Behavioural classification", "behavior", "pass", "Pointer and key timing look human")]).behavior.sentence).toBe("Pointer and key timing look human");
    expect(lineFor([row("Behavioural classification", "behavior", "warn", "Pointer and key input are borderline")]).behavior).toMatchObject({ status: "warn", symbol: "!", sentence: "Pointer and key input are borderline" });
  });

  it("keeps a name's capital when it starts a later summary", () => {
    const lines = lineFor([
      row("Request profile", "fingerprint", "warn", "Timezone does not match the IP location"),
      row("VPN / proxy / Tor intelligence", "fingerprint", "fail", REASON_PLAIN.ip_tor)
    ]);
    expect(lines.fingerprint.sentence).toBe("Timezone does not match the IP location, Tor exit address");
  });

  it("lists fingerprint concerns by their plain summaries, never by check name", () => {
    const lines = lineFor([
      row("Request profile", "fingerprint", "warn", "Timezone does not match the IP location"),
      row("Browser fingerprint", "fingerprint", "fail", "No WebGL graphics support"),
      row("Latency", "fingerprint", "pass", "Round-trip times look ordinary"),
      row("TLS fingerprint", "fingerprint", "na", "TLS fingerprint not available")
    ]);
    expect(lines.fingerprint).toMatchObject({ status: "fail", sentence: "Timezone does not match the IP location, no WebGL graphics support" });
    expect(lineFor([row("Latency", "fingerprint", "pass", "x")]).fingerprint.sentence).toBe("1 check agrees");
    expect(lineFor([row("Latency", "fingerprint", "pass", "x"), row("Request profile", "fingerprint", "pass", "y")]).fingerprint.sentence).toBe("All 2 checks agree");
  });

  it("reports a group with no judged rows as not checked, with n/a status", () => {
    const line = lineFor([row("Interaction", "behavior", "na", "Interaction test not taken")]).behavior;
    expect(line).toMatchObject({ status: "na", symbol: "–", statusLabel: "Not available", sentence: "Not checked in this run" });
    expect(lineFor([]).automation).toMatchObject({ status: "na", sentence: "Not checked in this run" });
  });
});

describe("buildVerdictExplanation", () => {
  it("returns null for missing, non-integer, or out-of-range scores", () => {
    expect(buildVerdictExplanation(null)).toBeNull();
    expect(buildVerdictExplanation([])).toBeNull();
    expect(buildVerdictExplanation({})).toBeNull();
    expect(buildVerdictExplanation({ score: Number.NaN })).toBeNull();
    expect(buildVerdictExplanation({ score: -1 })).toBeNull();
    expect(buildVerdictExplanation({ score: 101 })).toBeNull();
    expect(buildVerdictExplanation({ score: 75.5 })).toBeNull();
  });

  it("explains ordinary clean and penalized scores with zero-point info findings", () => {
    const clean = buildVerdictExplanation({
      score: 100,
      classification_rule: "score",
      reasons: [{ id: "do_not_track_on", severity: "low", points: 0 }],
      coverage: { level: "high", checked: ["webrtc", "behavior", "dns_resolver", "interaction_challenge"], unchecked: ["ip_intelligence", "managed_bot_score"] }
    });
    expect(clean.math).toEqual({
      base: 100,
      rawDeductions: 0,
      scoredCount: 0,
      infoCount: 1,
      capAdjustments: [],
      clampedToZero: false,
      finalScore: 100
    });
    expect(clean.ruleText).toBe("Classified from the 0–100 score.");
    expect(clean.coverage).toEqual({
      level: "high",
      ran: 4,
      total: 6,
      unchecked: ["IP reputation", "Cloudflare bot score"]
    });
  });

  it("reconciles category_caps and 0-clamping without duplicating cap rules", () => {
    const capped = buildVerdictExplanation({
      score: 30,
      classification_rule: "score",
      category_caps: [{ category: "network", raw_points: 128, cap: 45 }],
      reasons: [
        { id: "ip_tor", severity: "high", points: 45 },
        { id: "ip_proxy", severity: "high", points: 35 },
        { id: "ip_vpn", severity: "high", points: 30 },
        { id: "ip_datacenter", severity: "medium", points: 18 },
        { id: "behavior_score_low", severity: "high", points: 25 }
      ]
    });
    expect(capped.math).toEqual({
      base: 100,
      rawDeductions: 153,
      scoredCount: 5,
      infoCount: 0,
      capAdjustments: [{ category: "Network", rawPoints: 128, cap: 45, saved: 83 }],
      clampedToZero: false,
      finalScore: 30
    });

    const clamped = buildVerdictExplanation({
      score: 0,
      classification_rule: "decisive:navigator_webdriver",
      reasons: [
        { id: "navigator_webdriver", severity: "high", points: 40 },
        { id: "client_headless_user_agent", severity: "high", points: 40 },
        { id: "synthetic_input", severity: "high", points: 30 }
      ]
    });
    expect(clamped.math.clampedToZero).toBe(true);
    expect(clamped.math.finalScore).toBe(0);
    expect(clamped.ruleText).toContain("decisive automation marker fired: WebDriver detected.");
  });

  it("explains high_severity_cap and handles missing optional fields safely", () => {
    const res = buildVerdictExplanation({
      score: 80,
      classification_rule: "high_severity_cap",
      reasons: [{ id: "ipqs_high_fraud_score", severity: "high", points: 20 }]
    });
    expect(res.ruleText).toBe("Capped at Hard to tell because at least one high-severity finding fired.");
    expect(res.coverage).toBeNull();
  });

  it("omits numerical breakdown when fields cannot reconcile with final score or are malformed", () => {
    const mismatch = buildVerdictExplanation({
      score: 55,
      classification_rule: "score",
      reasons: [{ id: "ip_proxy", severity: "high", points: 35 }]
    });
    expect(mismatch.math).toBeNull();
    expect(mismatch.ruleText).toBe("Classified from the 0–100 score.");

    const malformed = buildVerdictExplanation({
      score: 70,
      reasons: [{ id: "x", points: -5 }],
      category_caps: "bad"
    });
    expect(malformed.math).toBeNull();

    // Rejects malformed reason entries instead of silently filtering them out.
    const nullReason = buildVerdictExplanation({
      score: 65,
      reasons: [null, { id: "ip_proxy", points: 35 }]
    });
    expect(nullReason.math).toBeNull();

    // Rejects duplicate category_caps entries.
    const dupCaps = buildVerdictExplanation({
      score: 90,
      category_caps: [
        { category: "network", raw_points: 80, cap: 45 },
        { category: "network", raw_points: 80, cap: 45 }
      ],
      reasons: [{ id: "ip_tor", points: 45 }, { id: "ip_proxy", points: 35 }]
    });
    expect(dupCaps.math).toBeNull();

    // Rejects impossible cap totals greater than reported raw deductions.
    const impossibleCap = buildVerdictExplanation({
      score: 100,
      category_caps: [{ category: "network", raw_points: 80, cap: 45 }],
      reasons: [{ id: "locale_country_mismatch", points: 5 }]
    });
    expect(impossibleCap.math).toBeNull();

    // Requires both coverage.checked and coverage.unchecked to be valid string arrays.
    expect(buildVerdictExplanation({ score: 100, coverage: { level: "low", checked: ["webrtc"] } }).coverage).toBeNull();
    expect(buildVerdictExplanation({ score: 100, coverage: { level: "low", checked: ["webrtc"], unchecked: [123] } }).coverage).toBeNull();
  });
});
