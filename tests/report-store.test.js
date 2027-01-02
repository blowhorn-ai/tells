import { describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import worker from "../src/worker.js";
import { persistReport, forgetReport, currentMode } from "../src/report-catalog.js";
import { recognizeAgent } from "../src/agent-recognition.js";
import { BUDGET, computeMode, keepRaw, retentionDays } from "../src/report-budget.js";
import { aggregateRow, collectionStats, compactReports, pruneReports } from "../src/report-store.js";
import { createWorkerEnv } from "./worker-env.js";
import { createD1, createR2 } from "./d1-sqlite.js";

const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const T0 = new Date("2026-11-25T10:30:00Z");
const T1 = new Date("2026-11-25T11:05:00Z");
const uuid = (n) => `3f1c2a84-5b6d-4e7f-8a9b-${String(n).padStart(12, "0")}`;

function report(overrides = {}) {
  return {
    schema_version: 1,
    verdict: {
      score: 58, classification: "suspicious", risk: "medium",
      reasons: [{ id: "missing_accept", severity: "medium", points: 12 }, { id: "ua_mismatch", severity: "high", points: 30 }]
    },
    server: { userAgent: chrome, cf: { country: "gb" }, datacenterHeuristic: { isLikelyDatacenter: true } },
    client: { interaction: { task: { completed: false } } },
    detections: [{ name: "Request profile", status: "checked" }],
    ...overrides
  };
}

function setup(extra = {}) {
  const d1 = createD1();
  const r2 = createR2();
  return { d1, r2, env: createWorkerEnv({ REPORTS: d1, RAW: r2, AGENT_CODE_SECRET: "test-code-secret", ...extra }) };
}

describe("budget modes", () => {
  const usage = (over = {}) => ({ disabled: false, ledgerOk: true, day: { accepted: 0, d1_writes: 0 }, rawBytes: 0, monthClassA: 0, ...over });

  it("picks a mode from the highest budget ratio", () => {
    expect(computeMode(usage())).toBe("normal");
    expect(computeMode(usage({ day: { accepted: 0.6 * BUDGET.dailyReports, d1_writes: 0 } }))).toBe("tighten");
    expect(computeMode(usage({ rawBytes: 0.75 * BUDGET.rawBytes }))).toBe("sample");
    expect(computeMode(usage({ day: { accepted: 0, d1_writes: 0.9 * BUDGET.dailyD1Writes } }))).toBe("aggregate");
    expect(computeMode(usage({ monthClassA: 0.96 * BUDGET.monthlyClassA }))).toBe("count");
    expect(computeMode(usage({ rawBytes: BUDGET.rawBytes }))).toBe("off");
  });

  it("fails closed when disabled, unreadable or malformed", () => {
    expect(computeMode(usage({ disabled: true }))).toBe("off");
    expect(computeMode(usage({ ledgerOk: false }))).toBe("off");
    expect(computeMode(null)).toBe("off");
    expect(computeMode(usage({ day: { accepted: Number.NaN } }))).toBe("off");
  });

  it("shortens retention and samples raw as the budget fills", () => {
    expect(retentionDays("normal")).toBe(90);
    expect(retentionDays("tighten")).toBeLessThan(90);
    expect(keepRaw("normal", uuid(1), 0)).toBe(true);
    expect(keepRaw("aggregate", uuid(1), 5)).toBe(false);
    expect(keepRaw("sample", uuid(1), 3)).toBe(true);
  });
});

describe("ingest", () => {
  it("stores one row per run and counts it once", async () => {
    const { env, d1 } = setup();
    expect(await persistReport(env, report(), uuid(1), T0)).toBe("stored");
    expect(await persistReport(env, report(), uuid(1), T0)).toBe("stored");
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(1);
    expect(d1.db.prepare("SELECT SUM(accepted) n FROM ledger").get().n).toBe(1);
  });

  it("keeps one row when the same visit is read again, with the later reading", async () => {
    const { env, d1 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    const later = report({ verdict: { score: 20, classification: "likely_bot", risk: "high", reasons: [{ id: "honeypot_triggered", severity: "high", points: 35 }] } });
    await persistReport(env, later, uuid(1), T1);
    const rows = d1.db.prepare("SELECT score, classification, reasons, received_at FROM reports").all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ score: 20, classification: "likely_bot", received_at: T0.toISOString() });
    expect(rows[0].reasons).toContain("honeypot_triggered");
    expect(d1.db.prepare("SELECT SUM(accepted) n FROM ledger").get().n).toBe(1);
    await forgetReport(env, uuid(1), T1);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
  });

  it("recognizes a flagged agent on a later visit, and nobody else", async () => {
    const { env, d1 } = setup();
    const visit = (reasons) => report({
      verdict: { score: 20, classification: "likely_bot", risk: "high", reasons },
      client: { browser: { platform: "Linux x86_64" }, fingerprints: { canvas: { hash: "aa" } } }
    });
    const trapped = visit([{ id: "honeypot_triggered", severity: "high", points: 35 }]);
    const first = await recognizeAgent(env, trapped, uuid(1), T0);
    expect(first).toMatchObject({ earlier_runs: 0, first_seen: null });
    await persistReport(env, { ...trapped, recognition: first }, uuid(1), T0);
    // The same run read again is not an earlier run.
    expect(await recognizeAgent(env, trapped, uuid(1), T0)).toMatchObject({ earlier_runs: 0 });
    expect(await recognizeAgent(env, trapped, uuid(2), T1)).toEqual({ code: first.code, earlier_runs: 1, first_seen: T0.toISOString() });
    expect(await recognizeAgent(env, visit([]), uuid(3), T1)).toBeNull();
    // The code is keyed: another secret gives another code, and no secret gives none.
    expect((await recognizeAgent({ ...env, AGENT_CODE_SECRET: "other" }, trapped, uuid(2), T1)).code).not.toBe(first.code);
    expect(await recognizeAgent({ ...env, AGENT_CODE_SECRET: "" }, trapped, uuid(2), T1)).toBeNull();
    await persistReport(env, visit([]), uuid(3), T1);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports WHERE agent_code IS NOT NULL").get().n).toBe(1);
    await forgetReport(env, uuid(1), T1);
    expect(await recognizeAgent(env, trapped, uuid(2), T1)).toMatchObject({ earlier_runs: 0 });
  });

  it("answers a flagged run with its code, and not when collection is off", async () => {
    const { env, d1 } = setup();
    const post = (headers) => worker.fetch(new Request("https://tells.blowhorn.ai/api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": chrome, ...headers },
      body: JSON.stringify({ tells: { honeypot: 1 }, fingerprints: { canvas: { hash: "aa" } } })
    }), env);
    const off = await (await post({ "X-Tells-Run": uuid(1), "X-Tells-Collect": "off" })).json();
    expect(off.recognition).toBeUndefined();
    const on = await (await post({ "X-Tells-Run": uuid(2) })).json();
    expect(on.recognition.code).toMatch(/^[0-9a-f]{32}$/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(d1.db.prepare("SELECT agent_code FROM reports WHERE run_id = ?").get(uuid(2)).agent_code).toBe(on.recognition.code);
  });

  it("writes nothing when the kill switch is set or the ledger is unreadable", async () => {
    const off = setup({ COLLECT_DISABLED: "1" });
    expect(await persistReport(off.env, report(), uuid(1), T0)).toBe(false);
    expect(off.d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
    const broken = setup();
    broken.d1.stats.failNext = true;
    expect(await persistReport(broken.env, report(), uuid(1), T0)).toBe(false);
  });

  it("only counts once the daily report budget is nearly full, and stops at the budget", async () => {
    const { env, d1 } = setup();
    d1.db.prepare("INSERT INTO ledger (period, accepted) VALUES ('2026-11-25', ?)").run(Math.ceil(0.96 * BUDGET.dailyReports));
    expect(await currentMode(env, T0)).toBe("count");
    expect(await persistReport(env, report(), uuid(2), T0)).toBe("counted");
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
    d1.db.prepare("UPDATE ledger SET accepted = ?").run(BUDGET.dailyReports);
    expect(await persistReport(env, report(), uuid(3), T0)).toBe(false);
  });

  it("works without the bindings", async () => {
    expect(await persistReport(createWorkerEnv(), report(), uuid(1), T0)).toBe(false);
  });
});

describe("compaction", () => {
  it("skips an opt-out during an archive write while saving the other reports", async () => {
    const { env, d1, r2 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    await persistReport(env, report(), uuid(2), T0);
    let atPut;
    const started = new Promise((resolve) => { atPut = resolve; });
    let releasePut;
    const held = new Promise((resolve) => { releasePut = resolve; });
    const put = r2.put.bind(r2);
    r2.put = async (...args) => {
      atPut();
      await held;
      return put(...args);
    };
    const compacting = compactReports(env, T1);
    await started;
    let confirmed = false;
    const removal = worker.fetch(new Request("https://t.example/api/report/forget", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run_id: uuid(1) })
    }), env, {}).then((response) => {
      confirmed = response.ok;
      return response;
    });
    while (!d1.db.prepare("SELECT 1 FROM report_opt_outs WHERE run_id = ?").get(uuid(1))) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    try {
      expect(confirmed).toBe(false);
    } finally {
      releasePut();
      await Promise.all([compacting, removal]);
    }
    expect((await removal).status).toBe(200);
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").get().n).toBe(1);
    expect([...r2.objects.values()].map((body) => JSON.parse(gunzipSync(body).toString()).run_id)).toEqual([uuid(2)]);
    expect(d1.db.prepare("SELECT run_id, state FROM reports").all()).toEqual([{ run_id: uuid(2), state: 1 }]);
  });

  it("discards an archive attempt when daily cleanup deletes a reserved report", async () => {
    const { env, d1, r2 } = setup();
    const fresh = new Date(T0.getTime() + 2 * 60_000);
    await persistReport(env, report(), uuid(1), T0);
    await persistReport(env, report(), uuid(2), fresh);
    const expiresAt = d1.db.prepare("SELECT expires_at FROM reports WHERE run_id = ?").get(uuid(1)).expires_at;
    const cleanupTime = new Date(expiresAt);
    const archiveTime = new Date(cleanupTime.getTime() - 60_000);

    let atPut;
    const started = new Promise((resolve) => { atPut = resolve; });
    let releasePut;
    const held = new Promise((resolve) => { releasePut = resolve; });
    const put = r2.put.bind(r2);
    r2.put = async (key, body, options) => {
      atPut(key);
      await held;
      return put(key, body, options);
    };
    const compacting = compactReports(env, archiveTime);
    const staleKey = await started;
    try {
      expect(await pruneReports(env, cleanupTime)).toBe(true);
      expect(d1.db.prepare("SELECT run_id FROM reports").all()).toEqual([{ run_id: uuid(2) }]);
      expect(d1.db.prepare("SELECT COUNT(*) AS n FROM report_archive_attempt").get().n).toBe(1);
    } finally {
      releasePut();
      await compacting;
    }

    expect(await compacting).toMatchObject({ compacted: 1, pending: false });
    expect(r2.objects.has(staleKey)).toBe(false);
    expect(r2.objects.size).toBe(1);
    const [[key, body]] = [...r2.objects];
    expect(JSON.parse(gunzipSync(body).toString()).run_id).toBe(uuid(2));
    expect(d1.db.prepare("SELECT key, reports FROM raw_objects").all()).toEqual([{ key, reports: 1 }]);
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").get().n).toBe(1);
  });

  it("prevents an abandoned archive writer from storing a late object", async () => {
    const { env, d1, r2 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    let atPut;
    const started = new Promise((resolve) => { atPut = resolve; });
    let releasePut;
    const held = new Promise((resolve) => { releasePut = resolve; });
    const put = r2.put.bind(r2);
    r2.put = async (key, body, options) => {
      atPut(key);
      await held;
      return put(key, body, options);
    };
    const abandoned = compactReports(env, T1);
    const oldKey = await started;
    r2.put = put;
    try {
      expect(await compactReports(env, T1)).toMatchObject({ pending: true, compacted: 0 });
      d1.db.prepare("UPDATE report_archive_attempt SET started_at = 0").run();
      expect(await compactReports(env, T1)).toMatchObject({ pending: false, compacted: 1 });
    } finally {
      releasePut();
      await expect(abandoned).rejects.toThrow("Archive attempt was cancelled");
    }
    expect(gunzipSync(r2.objects.get(oldKey)).toString()).toBe("");
    expect(d1.db.prepare("SELECT key FROM raw_objects").all()).toEqual(
      [...r2.objects.keys()].filter((key) => key !== oldKey).map((key) => ({ key }))
    );
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").get().n).toBe(1);
  });

  it("aggregates waiting rows and writes one gzipped object per hour", async () => {
    const { env, d1, r2 } = setup();
    for (let i = 1; i <= 5; i += 1) await persistReport(env, report(), uuid(i), T0);
    const result = await compactReports(env, T1);
    expect(result).toMatchObject({ mode: "normal", compacted: 5, objects: 1 });
    expect(r2.calls.put).toBe(1);
    expect(r2.calls.list).toBe(0);
    const [[key, body]] = [...r2.objects];
    expect(key).toMatch(/^reports\/2026\/11\/25\/10-\d+-[0-9a-f-]+\.ndjson\.gz$/);
    const lines = gunzipSync(Buffer.from(body)).toString().trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(5);
    expect(JSON.stringify(lines)).not.toContain("203.0.113");
    const agg = (dim, k) => d1.db.prepare("SELECT n FROM agg_counts WHERE dim = ? AND k = ?").get(dim, k)?.n;
    expect(agg("total", "all")).toBe(5);
    expect(agg("reason", "ua_mismatch")).toBe(5);
    expect(agg("pair", "missing_accept|ua_mismatch")).toBe(5);
    expect(agg("country", "GB")).toBe(5);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports WHERE state = 0").get().n).toBe(0);
    expect(d1.db.prepare("SELECT v FROM state WHERE k = 'raw_held_bytes'").get().v).toBeGreaterThan(0);
    expect(d1.db.prepare("SELECT COUNT(*) AS n FROM state WHERE k = 'compaction_conflict'").get().n).toBe(0);
    // A second run has nothing to do and makes no R2 call.
    expect((await compactReports(env, T1)).compacted).toBe(0);
    expect(r2.calls.put).toBe(1);
  });

  it("does not touch the current hour", async () => {
    const { env } = setup();
    await persistReport(env, report(), uuid(1), new Date("2026-11-25T11:10:00Z"));
    expect((await compactReports(env, T1)).compacted).toBe(0);
  });

  it("aggregates but writes no raw object in aggregate mode", async () => {
    const { env, d1, r2 } = setup();
    for (let i = 1; i <= 3; i += 1) await persistReport(env, report(), uuid(i), T0);
    d1.db.prepare("UPDATE ledger SET d1_writes = ?").run(0.9 * BUDGET.dailyD1Writes);
    const result = await compactReports(env, T1);
    expect(result).toMatchObject({ mode: "aggregate", compacted: 3, objects: 0 });
    expect(r2.calls.put).toBe(0);
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").get().n).toBe(3);
  });

  it("marks nothing when the R2 put fails and can archive the report on retry", async () => {
    const { env, d1, r2 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    const put = r2.put;
    r2.put = async () => { throw new Error("R2 down"); };
    await expect(compactReports(env, T1)).rejects.toThrow();
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports WHERE state = 0").get().n).toBe(1);
    r2.put = put;
    expect((await compactReports(env, T1)).compacted).toBe(1);
  });

  it("commits aggregates, the mark and the ledger together, or not at all", async () => {
    const { env, d1, r2 } = setup();
    for (let i = 1; i <= 6; i += 1) await persistReport(env, report(), uuid(i), T0);
    const before = d1.db.prepare("SELECT d1_writes AS w FROM ledger").get().w;
    d1.stats.failBatchAt = 3;
    await expect(compactReports(env, T1)).rejects.toThrow("batch failed");
    d1.stats.failBatchAt = undefined;
    expect(d1.db.prepare("SELECT COUNT(*) n FROM agg_counts").get().n).toBe(0);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports WHERE state = 0").get().n).toBe(6);
    // The put that happened before the failure is already in the ledger.
    expect(d1.db.prepare("SELECT r2_puts p FROM ledger").get().p).toBe(1);
    expect(d1.db.prepare("SELECT d1_writes AS w FROM ledger").get().w).toBeGreaterThanOrEqual(before);
    // The retry counts each run once.
    expect((await compactReports(env, T1)).compacted).toBe(6);
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").get().n).toBe(6);
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'reason' AND k = 'ua_mismatch'").get().n).toBe(6);
    expect(r2.objects.size).toBe(1);
    expect(d1.db.prepare("SELECT r2_puts p FROM ledger").get().p).toBe(2);
  });

  it("splits a chunk that would need too many statements, each batch atomic", async () => {
    const { env, d1, r2 } = setup();
    const wide = (i) => report({
      verdict: { score: 10 + (i % 80), classification: "likely_bot", risk: "high",
        reasons: Array.from({ length: 6 }, (_, j) => ({ id: `r${i}_${j}`, severity: "high", points: 1 })) }
    });
    for (let i = 1; i <= 200; i += 1) await persistReport(env, wide(i), uuid(i), T0);
    const result = await compactReports(env, T1);
    expect(result.compacted).toBeGreaterThan(0);
    for (const entry of d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").all()) expect(entry.n).toBeGreaterThan(0);
    // Whatever is left waits for the next run, and the totals add up once it has run.
    for (let i = 0; i < 5; i += 1) await compactReports(env, T1);
    expect(d1.db.prepare("SELECT SUM(n) s FROM agg_counts WHERE dim = 'total'").get().s).toBe(200);
    // R2 bookkeeping matches: every object written has its row, and the reports in the rows add up.
    const rowsInD1 = d1.db.prepare("SELECT key, reports FROM raw_objects").all();
    expect(new Set(rowsInD1.map((r) => r.key))).toEqual(new Set(r2.objects.keys()));
    expect(rowsInD1.reduce((sum, r) => sum + r.reports, 0)).toBe(200);
    expect(d1.db.prepare("SELECT SUM(r2_puts) p FROM ledger").get().p).toBe(r2.calls.put);
  });

  it("does not count rows again when another compaction already marked them", async () => {
    const { env, d1 } = setup();
    for (let i = 1; i <= 3; i += 1) await persistReport(env, report(), uuid(i), T0);
    const batch = env.REPORTS.batch.bind(env.REPORTS);
    env.REPORTS.batch = async (statements) => {
      if (statements[0]._sql.includes("compaction_conflict")) d1.db.prepare("UPDATE reports SET state = 1").run();
      return batch(statements);
    };
    await expect(compactReports(env, T1)).rejects.toThrow(/constraint/i);
    expect(d1.db.prepare("SELECT COUNT(*) AS n FROM agg_counts").get().n).toBe(0);
    expect(d1.db.prepare("SELECT COUNT(*) AS n FROM reports WHERE state = 0").get().n).toBe(0);
  });

  it("does nothing in off mode", async () => {
    const { env, r2 } = setup({ COLLECT_DISABLED: "1" });
    expect((await compactReports(env, T1)).mode).toBe("off");
    expect(r2.calls.put).toBe(0);
  });

  it("never issues more than one put per hour that has data, whatever the volume", async () => {
    const { env, r2 } = setup();
    for (let i = 1; i <= 200; i += 1) await persistReport(env, report(), uuid(i), T0);
    await compactReports(env, T1);
    expect(r2.calls.put).toBe(1);
  });

  it("aggregates a row from fixed shapes only", () => {
    const seen = [];
    aggregateRow({ received_day: "2026-11-25", classification: "x", reasons: "not json", detections: "[]", score: 101 }, (...a) => seen.push(a.join(":")));
    expect(seen).toContain("2026-11-25:score:9");
  });

  it("builds a run's pairs from its scoring reasons only", () => {
    const seen = [];
    const info = ["behavior_no_input", "do_not_track_on", "fingerprint_randomized"];
    const tells = ["ip_abuser", "ip_crawler", "ip_datacenter", "ip_proxy", "ip_tor", "ip_vpn"];
    const reasons = JSON.stringify([...info, ...tells].map((id) => ({ id })));
    aggregateRow({ received_day: "2026-11-25", classification: "likely_bot", reasons, detections: "[]" }, (...a) => seen.push(a.join(":")));
    const pairs = seen.filter((s) => s.includes(":pair:"));
    // Every reason is still counted, but the six pair slots go to the tells.
    expect(seen.filter((s) => s.includes(":reason:"))).toHaveLength(9);
    expect(pairs).toHaveLength(15);
    expect(pairs.some((p) => info.some((id) => p.includes(id)))).toBe(false);
  });
});

describe("prune and total", () => {
  it("deletes expired rows and objects, keeps aggregates and the total", async () => {
    const { env, d1, r2 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    await compactReports(env, T1);
    const later = new Date("2027-03-01T03:17:00Z");
    expect(await pruneReports(env, later)).toBe(true);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM raw_objects").get().n).toBe(0);
    expect(r2.objects.size).toBe(0);
    expect(r2.calls.list).toBe(0);
    expect(d1.db.prepare("SELECT v FROM state WHERE k = 'raw_held_bytes'").get().v).toBe(0);
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").get().n).toBe(1);
    const stats = await collectionStats(env, later);
    expect(stats).toMatchObject({ enabled: true, total_collected: 1, held_now: 0, since: "2026-11-25" });
    expect(d1.db.prepare("SELECT SUM(pruned) p FROM ledger").get().p).toBe(1);
  });

  it("keeps waiting rows until their own expiration even with collection disabled", async () => {
    const { env, d1 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    env.COLLECT_DISABLED = "1";
    const expires = new Date(d1.db.prepare("SELECT expires_at FROM reports").get().expires_at);
    expect(await pruneReports(env, new Date(expires.getTime() - 1))).toBe(true);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(1);
    expect(await pruneReports(env, expires)).toBe(true);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
    expect(await collectionStats(env, expires)).toMatchObject({ total_collected: 1, held_now: 0 });
  });

  it("deletes an expired waiting report during the scheduled job even if archiving fails", async () => {
    const { env, d1, r2 } = setup();
    const cleanupTime = new Date("2027-03-01T03:17:00Z");
    await persistReport(env, report(), uuid(1), T0);
    await persistReport(env, report(), uuid(2), new Date("2027-02-28T23:30:00Z"));
    r2.put = async () => {
      expect(d1.db.prepare("SELECT 1 FROM reports WHERE run_id = ?").get(uuid(1))).toBeUndefined();
      throw new Error("R2 down");
    };

    await expect(worker.scheduled({ scheduledTime: cleanupTime.getTime() }, env, {})).rejects.toThrow("R2 down");
    expect(d1.db.prepare("SELECT run_id, state FROM reports").all()).toEqual([{ run_id: uuid(2), state: 0 }]);
    expect(await collectionStats(env, cleanupTime)).toMatchObject({ total_collected: 2, held_now: 1 });
  });

  it("skips expired rows when the archive job runs again before daily cleanup", async () => {
    const { env, d1, r2 } = setup();
    const retryTime = new Date("2027-03-01T11:17:00Z");
    await persistReport(env, report(), uuid(1), T0);
    await persistReport(env, report(), uuid(2), new Date("2027-03-01T10:30:00Z"));

    expect(await compactReports(env, retryTime)).toMatchObject({ compacted: 1, pending: false });
    expect(r2.objects.size).toBe(1);
    const [[, body]] = [...r2.objects];
    expect(JSON.parse(gunzipSync(body).toString()).run_id).toBe(uuid(2));
    expect(d1.db.prepare("SELECT state FROM reports WHERE run_id = ?").get(uuid(1)).state).toBe(0);
    expect(d1.db.prepare("SELECT n FROM agg_counts WHERE dim = 'total'").all()).toEqual([{ n: 1 }]);
  });

  it("keeps the total when a visitor removes a run, and counts the removal once", async () => {
    const { env } = setup();
    await persistReport(env, report(), uuid(1), T0);
    await persistReport(env, report(), uuid(2), T0);
    await forgetReport(env, uuid(1), T0);
    await forgetReport(env, uuid(1), T0);
    expect(await collectionStats(env, T0)).toMatchObject({ total_collected: 2, removed_on_request: 1, held_now: 1 });
  });

  it("keeps an opt-out marker for 24 hours and prunes it afterward", async () => {
    const { env, d1 } = setup();
    expect(await forgetReport(env, uuid(1), T0)).toBe(true);
    expect(await pruneReports(env, T1)).toBe(true);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM report_opt_outs").get().n).toBe(1);
    const tomorrow = new Date("2026-11-26T10:30:00Z");
    expect(await pruneReports(env, tomorrow)).toBe(true);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM report_opt_outs").get().n).toBe(0);
  });

  it("does not add a count for a run that opted out before collection", async () => {
    const { env, d1 } = setup();
    const nearLimit = Math.ceil(0.96 * BUDGET.dailyReports);
    d1.db.prepare("INSERT INTO ledger (period, accepted) VALUES ('2026-11-25', ?)").run(nearLimit);
    expect(await forgetReport(env, uuid(1), T0)).toBe(true);
    expect(await persistReport(env, report(), uuid(1), T0)).toBe(false);
    expect(await collectionStats(env, T0)).toMatchObject({ total_collected: nearLimit });
  });

  it("removes an existing row without confirming protection when the write budget is exhausted", async () => {
    const { env, d1 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    d1.db.prepare("UPDATE ledger SET d1_writes = ?").run(BUDGET.dailyD1Writes);
    expect(await forgetReport(env, uuid(1), T0)).toBe(false);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM report_opt_outs").get().n).toBe(0);
  });

  it("does not count the runs that were only counted as held", async () => {
    const { env, d1 } = setup();
    d1.db.prepare("INSERT INTO ledger (period, accepted) VALUES ('2026-11-25', ?)").run(Math.ceil(0.96 * BUDGET.dailyReports));
    await persistReport(env, report(), uuid(9), T0);
    const stats = await collectionStats(env, T0);
    expect(stats.total_collected).toBe(Math.ceil(0.96 * BUDGET.dailyReports) + 1);
    expect(stats.held_now).toBe(Math.ceil(0.96 * BUDGET.dailyReports));
  });

  it("stats cost a read of the ledger only, never a scan of the reports", async () => {
    const { env, d1 } = setup();
    for (let i = 1; i <= 20; i += 1) await persistReport(env, report(), uuid(i), T0);
    const seen = [];
    const original = d1.prepare;
    d1.prepare = (sql) => { seen.push(sql); return original(sql); };
    await collectionStats(env, T0);
    expect(seen.join(" ")).not.toMatch(/FROM reports/);
  });
});

describe("/api/stats and the Worker", () => {
  it("reports the total collected", async () => {
    const { env } = setup();
    await persistReport(env, report(), uuid(1), T0);
    const response = await worker.fetch(new Request("https://t.example/api/stats", { headers: { "cf-connecting-ip": "203.0.113.9" } }), env, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ enabled: true, total_collected: 1 });
  });

  it("reports disabled without storage", async () => {
    const response = await worker.fetch(new Request("https://t.example/api/stats"), createWorkerEnv(), {});
    expect((await response.json()).enabled).toBe(false);
  });

  it("scheduled runs the hourly job and prunes only at 03 UTC", async () => {
    const { env, r2 } = setup();
    await persistReport(env, report(), uuid(1), T0);
    await worker.scheduled({ scheduledTime: T1.getTime() }, env, { waitUntil() {} });
    expect(r2.calls.put).toBe(1);
    expect(r2.calls.delete).toBe(0);
  });
});

describe("wrangler.json spend guard", () => {
  it("allows only the free bindings", async () => {
    const { readFileSync } = await import("node:fs");
    const config = JSON.parse(readFileSync(new URL("../wrangler.json", import.meta.url), "utf8"));
    const allowed = new Set(["$schema", "name", "main", "compatibility_date", "routes", "workers_dev", "preview_urls",
      "placement", "assets", "ratelimits", "vars", "triggers", "observability", "d1_databases", "r2_buckets"]);
    for (const key of Object.keys(config)) expect(allowed.has(key), `unexpected wrangler.json key: ${key}`).toBe(true);
    for (const d1 of config.d1_databases ?? []) expect(d1.binding).toBe("REPORTS");
    for (const r2 of config.r2_buckets ?? []) expect(r2.binding).toBe("RAW");
    expect(JSON.stringify(config)).not.toMatch(/durable|queues|logpush|REPLACE/i);
  });
});
