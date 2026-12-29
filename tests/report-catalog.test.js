import { describe, expect, it } from "vitest";
import worker from "../src/worker.js";
import {
  collectionOptedOut,
  redactReport,
  uaFamily,
  validRunId
} from "../src/report-catalog.js";
import { createWorkerEnv } from "./worker-env.js";
import { createD1, createR2 } from "./d1-sqlite.js";

const RUN = "3f1c2a84-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const sample = {
  schema_version: 1,
  verdict: { score: 58, classification: "suspicious", risk: "medium", reasons: [{ id: "missing_accept", severity: "medium", points: 12, message: "free text" }] },
  server: {
    ip: "203.0.113.44",
    userAgent: chrome,
    headers: { cookie: "secret" },
    cf: { country: "gb" },
    datacenterHeuristic: { isLikelyDatacenter: true },
    ipIntel: { provider: "ipapi" }
  },
  client: { page: { url: "https://t.example/?token=1", referrer: "https://r.example/" }, interaction: { task: { completed: true } } },
  detections: [{ name: "Request profile", status: "checked", notes: "free text" }]
};

describe("redactReport", () => {
  it("keeps only the allow listed fields", () => {
    const row = redactReport(sample, RUN, new Date("2026-11-25T12:00:00Z"));
    expect(row).toMatchObject({
      run_id: RUN,
      received_day: "2026-11-25",
      expires_at: "2027-02-23T12:00:00.000Z",
      score: 58,
      classification: "suspicious",
      ua_family: "Chrome 126",
      os_family: "macOS",
      country: "GB",
      asn_class: "datacenter",
      interaction_completed: 1
    });
    const text = JSON.stringify(row);
    for (const secret of ["203.0.113.44", "cookie", "secret", "token=1", "r.example", "free text", "ipapi"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("does not store extension probe names, ids, or urls", () => {
    const report = {
      ...sample,
      client: {
        ...sample.client,
        surfaces: {
          extensions: {
            enabled: true,
            detectedCount: 2,
            detected: [
              {
                name: "Grammarly",
                url: "chrome-extension://kbfnbcaeplbcioakkpcpgfkobkghlhen/src/css/Grammarly-fonts.styles.css",
                kind: "style"
              },
              {
                name: "1Password",
                url: "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/app/app.html",
                kind: "fetch"
              }
            ],
            results: [
              {
                name: "uBlock Origin",
                detected: false,
                kind: "image",
                category: "content_blocker",
                url: "safari-web-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/page.html"
              }
            ],
            inconclusive: [
              { name: "uBlock Origin", reason: "miss", category: "content_blocker", product_id: "ublock-origin" }
            ],
            idFree: {
              schemeHits: [{ scheme: "moz-extension", count: 1, class: "firefox extension scheme url" }],
              contentBlocker: { active: true, class: "a content blocker appears to be active" }
            },
            insights: [
              { id: "password_manager", text: "A password manager is present, which is typical of real users." },
              { id: "content_blocker", text: "A content blocker is hiding bait elements." },
              { id: "writing_assistant", text: "A writing assistant is present, which is typical of real users and is not a bot signal." }
            ],
            browserFamily: "chromium",
            detectedCount: 2
          }
        }
      },
      detections: [
        { name: "Fingerprint surfaces", status: "checked", notes: "Grammarly insight sentence should not be stored" }
      ]
    };
    const text = JSON.stringify(redactReport(report, RUN, new Date("2026-11-25T12:00:00Z")));
    for (const secret of [
      "Grammarly",
      "1Password",
      "uBlock Origin",
      "kbfnbcaeplbcioakkpcpgfkobkghlhen",
      "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
      "chrome-extension://",
      "Grammarly-fonts",
      "moz-extension",
      "content blocker",
      "password_manager",
      "writing_assistant",
      "content_blocker",
      "ublock-origin",
      "A password manager is present",
      "A content blocker is hiding bait elements.",
      "A writing assistant is present",
      "safari-web-extension://",
      "detected_count",
      "blocker_active",
      "browser_family"
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toContain("insight sentence should not be stored");
  });

  it("names user agents by family", () => {
    expect(uaFamily("Mozilla/5.0 Firefox/130.0")).toBe("Firefox 130");
    expect(uaFamily("curl/8.0")).toBe("Other");
  });

  it.each([
    ["Edge on iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/140.0.3485.54 Mobile/15E148 Safari/604.1", "Edge 140"],
    ["Edge on Android", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36 EdgA/140.0.0.0", "Edge 140"],
    ["Edge on desktop", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/140.0.0.0", "Edge 140"],
    ["Firefox on iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/143.0 Mobile/15E148 Safari/605.1.15", "Firefox 143"],
    ["Chrome on iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.7339.39 Mobile/15E148 Safari/604.1", "Chrome 140"],
    ["Safari on iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", "Safari 18"]
  ])("names %s", (_name, ua, family) => {
    expect(uaFamily(ua)).toBe(family);
  });
});

describe("collection setting", () => {
  it("is on until the visitor opts out", () => {
    const req = (headers) => new Request("https://t.example/api/report", { method: "POST", headers });
    expect(collectionOptedOut(req({}))).toBe(false);
    expect(collectionOptedOut(req({ "x-tells-collect": "on" }))).toBe(false);
    expect(collectionOptedOut(req({ "x-tells-collect": "off" }))).toBe(true);
    expect(collectionOptedOut(req({ "sec-gpc": "1" }))).toBe(false);
  });

  it("accepts only uuid run ids", () => {
    expect(validRunId(RUN)).toBe(true);
    expect(validRunId("not-a-uuid")).toBe(false);
    expect(validRunId(null)).toBe(false);
  });
});

describe("/api/report collection", () => {
  const post = (headers = {}) => new Request("https://t.example/api/report", {
    method: "POST",
    headers: { "cf-connecting-ip": "203.0.113.44", "user-agent": chrome, ...headers },
    body: JSON.stringify({ page: { url: "https://t.example/" } })
  });

  async function run(headers, extra = {}) {
    const d1 = createD1();
    const pending = [];
    const response = await worker.fetch(post(headers), createWorkerEnv({ REPORTS: d1, RAW: createR2(), ...extra }), { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending);
    return { d1, response, count: d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n };
  }

  it("keeps a redacted copy by default", async () => {
    const { response, count, d1 } = await run({ "x-tells-run": RUN });
    expect(response.status).toBe(200);
    expect(count).toBe(1);
    expect(JSON.stringify(d1.db.prepare("SELECT * FROM reports").all())).not.toContain("203.0.113.44");
  });

  it("keeps nothing when the visitor opted out", async () => {
    const { response, count } = await run({ "x-tells-run": RUN, "x-tells-collect": "off" });
    expect(response.status).toBe(200);
    expect(count).toBe(0);
  });

  it("ignores Global Privacy Control", async () => {
    expect((await run({ "x-tells-run": RUN, "sec-gpc": "1" })).count).toBe(1);
  });

  it("keeps nothing for a run without a valid run id", async () => {
    expect((await run({})).count).toBe(0);
  });

  it("keeps nothing when the kill switch is set", async () => {
    expect((await run({ "x-tells-run": RUN }, { COLLECT_DISABLED: "1" })).count).toBe(0);
  });

  it("still answers when storage fails", async () => {
    const d1 = createD1();
    d1.stats.failNext = true;
    const response = await worker.fetch(post({ "x-tells-run": RUN }), createWorkerEnv({ REPORTS: d1 }), { waitUntil() {} });
    expect(response.status).toBe(200);
  });

  it("removes a run on forget", async () => {
    const d1 = createD1();
    const pending = [];
    const ctx = { waitUntil: (p) => pending.push(p) };
    const env = createWorkerEnv({ REPORTS: d1 });
    await worker.fetch(post({ "x-tells-run": RUN }), env, ctx);
    await Promise.all(pending);
    const forget = await worker.fetch(new Request("https://t.example/api/report/forget", {
      method: "POST",
      headers: { "cf-connecting-ip": "203.0.113.44" },
      body: JSON.stringify({ run_id: RUN })
    }), env, ctx);
    expect(forget.status).toBe(200);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
  });
});
