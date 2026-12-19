// Intent: sharing a result is a deliberate press. The shared copy holds only allow-listed fields (nothing from the
// compare page's omission list), the link stops working 30 days later, and shared pages are never indexed.
import { describe, expect, it } from "vitest";
import worker from "../src/worker.js";
import { MAX_SHARES_PER_DAY, SHARE_DAYS, createShare, newShareId, pruneShares, readShare, redactForShare, renderSharePage } from "../src/share.js";
import { knownGoodBrowserReports } from "./e2e/fixtures/known-good-browsers.js";
import { createWorkerEnv } from "./worker-env.js";
import { createD1 } from "./d1-sqlite.js";
import Ajv2020 from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { CHECKS, concernSummary } from "../public/checks-view-model.js";

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-12-18T12:00:00Z");

// The plan's redaction list, one recognizable value for each field, planted in a real known-good report.
const SENTINELS = {
  ip: "203.0.113.44",
  webrtcAddress: "198.51.100.77",
  webrtcCandidate: "candidate:842163049 1 udp 1677729535 198.51.100.77 61032 typ srflx",
  historyLength: 7391,
  extension: "SentinelExtensionProbeName",
  canvasHash: "sentinel-canvas-hash-9f3a41c2",
  gpuVendor: "SentinelGpuVendor",
  gpuRenderer: "SentinelGpuRenderer 9000",
  font: "SentinelFontFamilyOne"
};

function plantedReport() {
  const source = knownGoodBrowserReports[0];
  const client = structuredClone(source.client);
  client.browser = { ...client.browser, historyLength: SENTINELS.historyLength };
  client.network = { ...client.network, webrtc: { ...client.network?.webrtc, candidates: [SENTINELS.webrtcCandidate], publicIps: [SENTINELS.webrtcAddress] } };
  client.consistency = { ...client.consistency, webrtcPublicIps: [SENTINELS.webrtcAddress] };
  client.surfaces = { ...client.surfaces, extensions: { enabled: true, detected: [{ name: SENTINELS.extension }], detectedCount: 1, checked: 4 } };
  client.fingerprints = {
    ...client.fingerprints,
    canvas: { ...client.fingerprints?.canvas, supported: true, hash: SENTINELS.canvasHash },
    webgl: { ...client.fingerprints?.webgl, supported: true, vendor: SENTINELS.gpuVendor, renderer: SENTINELS.gpuRenderer },
    fonts: { ...client.fingerprints?.fonts, supported: true, list: [SENTINELS.font] }
  };
  return { headers: { ...source.headers, "cf-connecting-ip": SENTINELS.ip }, client };
}

function setup(extra = {}) {
  const d1 = createD1();
  return { d1, env: createWorkerEnv({ REPORTS: d1, ...extra }) };
}

async function share(env, { headers, client }, body = { share: true, client }) {
  return worker.fetch(new Request("https://tells.example/api/share", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body)
  }), env, {});
}

const open = (env, id, method = "GET") => worker.fetch(new Request(`https://tells.example/s/${id}`, { method }), env, {});
const stored = (d1) => d1.db.prepare("SELECT * FROM shared_reports").all();

describe("a redacted field never reaches the stored copy or the page", () => {
  it("keeps every field on the plan's redaction list out of the row and out of the page", async () => {
    const { env, d1 } = setup();
    const response = await share(env, plantedReport());
    expect(response.status).toBe(200);
    const { id, url } = await response.json();
    expect(url).toBe(`https://tells.example/s/${id}`);

    const rows = stored(d1);
    expect(rows).toHaveLength(1);
    const page = await (await open(env, id)).text();
    for (const [field, value] of Object.entries(SENTINELS)) {
      expect(JSON.stringify(rows[0]), `${field} in the stored row`).not.toContain(String(value));
      expect(page, `${field} in the page`).not.toContain(String(value));
    }
    // The controls above are real: the same values do travel in the full report the Worker scores.
    const full = await (await worker.fetch(new Request("https://tells.example/api/report", {
      method: "POST",
      headers: { "content-type": "application/json", ...plantedReport().headers },
      body: JSON.stringify(plantedReport().client)
    }), env, {})).text();
    expect(full).toContain(SENTINELS.ip);
    expect(full).toContain(SENTINELS.canvasHash);
  });

  it("stores the verdict, score and check rows the page shows", async () => {
    const { env, d1 } = setup();
    const { id } = await (await share(env, plantedReport())).json();
    const record = JSON.parse(stored(d1)[0].body);
    const planted = plantedReport();
    const scored = await (await worker.fetch(new Request("https://tells.example/api/report", {
      method: "POST", headers: { "content-type": "application/json", ...planted.headers }, body: JSON.stringify(planted.client)
    }), env, {})).json();
    expect(record).toMatchObject({
      schema_version: 1,
      score: scored.verdict.score,
      classification: scored.verdict.classification,
      risk: scored.verdict.risk
    });
    const validate = new Ajv2020({ allErrors: true, strict: false, validateFormats: false })
      .compile(JSON.parse(readFileSync(new URL("../schemas/shared-report.schema.json", import.meta.url), "utf8")));
    expect(validate(record), JSON.stringify(validate.errors)).toBe(true);
    expect(record.checks.map((check) => check.name)).toEqual(CHECKS.map((check) => check.name));
    const page = await (await open(env, id)).text();
    expect(page).toContain("Checks performed");
    expect(page).toContain("Request profile");
    // A check whose pass line is a function must read as a plain sentence, never as the function's source.
    expect(page).not.toContain("=>");
    expect(page).toContain("Nothing unusual found");
  });

  it("copies nothing it does not name: an unlisted field planted in the report stays out", () => {
    const record = redactForShare({
      schema_version: 1,
      verdict: { score: 40, classification: "suspicious", risk: "medium", reasons: [{ id: "missing_accept", severity: "medium", points: 12, message: "Seen from 203.0.113.9" }] },
      server: { ip: "203.0.113.9" },
      client: { browser: { historyLength: 12 } },
      secret: "SentinelUnlisted"
    }, T0);
    expect(JSON.stringify(record)).not.toMatch(/203\.0\.113\.9|SentinelUnlisted|historyLength/);
  });

  it("words a warning without a reason id the way the result page does", () => {
    const page = renderSharePage({ score: 60, classification: "suspicious", schema_version: 1, catalog_version: "1", scored_at: T0.toISOString(), expires_at: T0.toISOString(),
      checks: [{ name: "Worker consistency", status: "warn", reason: null }] });
    expect(page).toContain(concernSummary("Worker consistency", null));
    expect(page).not.toContain("Other finding");
  });

  it("escapes anything it prints", () => {
    const page = renderSharePage({ score: 5, classification: "likely_bot", schema_version: 1, catalog_version: "1", scored_at: T0.toISOString(), expires_at: T0.toISOString(),
      checks: [{ name: "<script>alert(1)</script>", status: "fail", reason: "\"><img src=x>" }] });
    expect(page).not.toContain("<script>alert(1)</script>");
    expect(page).not.toContain("<img src=x>");
  });
});

describe("opt-in", () => {
  it("stores nothing for a run that is not shared", async () => {
    const { env, d1 } = setup();
    const { headers, client } = plantedReport();
    await worker.fetch(new Request("https://tells.example/api/report", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(client) }), env, {});
    expect(stored(d1)).toHaveLength(0);
  });

  it("refuses a share request that does not say share: true", async () => {
    const { env, d1 } = setup();
    const planted = plantedReport();
    const response = await share(env, planted, { client: planted.client });
    expect(response.status).toBe(400);
    expect(stored(d1)).toHaveLength(0);
  });

  it("answers 503 and stores nothing when no database is bound", async () => {
    const response = await share(createWorkerEnv(), plantedReport());
    expect(response.status).toBe(503);
  });

  it("stops at the daily cap so the table cannot outgrow the free allowance", async () => {
    const { env, d1 } = setup();
    for (let i = 0; i < MAX_SHARES_PER_DAY; i += 1) {
      d1.db.prepare("INSERT INTO shared_reports (id, created_at, expires_at, body) VALUES (?, ?, ?, '{}')")
        .run(`cap${String(i).padStart(19, "0")}`, T0.toISOString(), new Date(T0.getTime() + SHARE_DAYS * DAY).toISOString());
    }
    d1.db.prepare("INSERT INTO ledger (period, shares) VALUES (?, ?)").run("2026-12-18", MAX_SHARES_PER_DAY);
    const before = d1.queries.length;
    expect(await createShare(env, { verdict: {} }, T0)).toEqual({ refused: "busy" });
    expect(stored(d1)).toHaveLength(MAX_SHARES_PER_DAY);
    // A refused request never reads the shared_reports table.
    expect(d1.queries.slice(before).filter((sql) => /shared_reports/.test(sql))).toEqual([]);
  });
});

describe("links last 30 days", () => {
  it("tells the sharer the end as a date and a time, not a bare date", async () => {
    const { env } = setup();
    const { id } = await (await share(env, plantedReport())).json();
    const page = await (await open(env, id)).text();
    expect(page).toMatch(/stops working on <time datetime="[^"]+">\d{4}-\d{2}-\d{2} at \d{2}:\d{2} UTC<\/time>/);
  });

  it("expires a link exactly 30 days after the share", async () => {
    const { env } = setup();
    const created = await createShare(env, { verdict: { score: 70, classification: "likely_human", risk: "low", reasons: [] } }, T0);
    expect(created.expires_at).toBe("2027-01-17T12:00:00.000Z");
    expect(await readShare(env, created.id, new Date(T0.getTime() + SHARE_DAYS * DAY - 1))).toMatchObject({ score: 70 });
    expect(await readShare(env, created.id, new Date(T0.getTime() + SHARE_DAYS * DAY))).toBeNull();
  });

  it("shows nothing for an expired link, and deletes the stored copy", async () => {
    const { env, d1 } = setup();
    const { id } = await (await share(env, plantedReport())).json();
    const live = await open(env, id);
    expect(live.status).toBe(200);

    d1.db.prepare("UPDATE shared_reports SET expires_at = ?").run(new Date(Date.now() - 1000).toISOString());
    const gone = await open(env, id);
    const unknown = await open(env, newShareId());
    expect(gone.status).toBe(404);
    const body = await gone.text();
    expect(body).toBe(await unknown.text());
    expect(body).not.toContain("Checks performed");
    expect(body).not.toContain("Looks like");
    expect(stored(d1)).toHaveLength(0);
  });

  it("answers a malformed id without reading the database", async () => {
    const { env, d1 } = setup();
    const before = d1.stats.statements;
    const response = await open(env, "short");
    expect(response.status).toBe(404);
    expect(d1.stats.statements).toBe(before);
  });

  it("deletes expired copies on the hourly job and keeps live ones", async () => {
    const { env, d1 } = setup();
    const old = await createShare(env, { verdict: {} }, new Date(T0.getTime() - 31 * DAY));
    const fresh = await createShare(env, { verdict: {} }, T0);
    expect(await pruneShares(env, T0)).toBe(true);
    expect(stored(d1).map((row) => row.id)).toEqual([fresh.id]);
    expect(old.id).not.toBe(fresh.id);
  });

  it("counts each share in the ledger, so the cap is one point read", async () => {
    const { env, d1 } = setup();
    await createShare(env, { verdict: {} }, T0);
    await createShare(env, { verdict: {} }, T0);
    expect(d1.db.prepare("SELECT shares FROM ledger WHERE period = '2026-12-18'").get().shares).toBe(2);
  });

  it("makes ids unguessable: 128 random bits, never repeated", () => {
    const ids = new Set(Array.from({ length: 200 }, newShareId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe("shared pages stay out of search engines", () => {
  it("tells search engines not to index a live page, in the header and in the page", async () => {
    const { env } = setup();
    const { id } = await (await share(env, plantedReport())).json();
    const response = await open(env, id);
    expect(response.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.text()).toMatch(/<meta name="robots" content="[^"]*noindex/);
  });

  it("says the same on an unavailable page and on a HEAD request", async () => {
    const { env } = setup();
    const missing = await open(env, newShareId());
    expect(missing.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(await missing.text()).toMatch(/<meta name="robots" content="[^"]*noindex/);
    const { id } = await (await share(env, plantedReport())).json();
    const head = await open(env, id, "HEAD");
    expect(head.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(await head.text()).toBe("");
  });

  it("has no listing route: /s/ alone falls through to the static assets", async () => {
    const { env } = setup();
    const response = await worker.fetch(new Request("https://tells.example/s/"), createWorkerEnv({ ...env, ASSETS: { fetch: async () => new Response("asset", { status: 404 }) } }), {});
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("asset");
  });
});
