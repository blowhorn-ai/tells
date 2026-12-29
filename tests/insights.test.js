import { describe, expect, it } from "vitest";
import { refreshInsights } from "../src/insights-store.js";
import { SAMPLE_LABEL, buildInsights, shareCardSvg, windowStart } from "../src/insights.js";
import { placeInCrowd } from "../public/crowd.js";
import worker from "../src/worker.js";
import { persistReport } from "../src/report-catalog.js";
import { aggregateRow, compactReports } from "../src/report-store.js";
import { createWorkerEnv } from "./worker-env.js";
import { createD1, createR2 } from "./d1-sqlite.js";

const NOW = new Date("2026-11-25T12:00:00Z");
const row = (dim, k, n, day = "2026-11-24") => ({ day, dim, k, n });
const rows = [
  row("total", "all", 100),
  row("class", "likely_human", 60), row("class", "suspicious", 25), row("class", "likely_bot", 15),
  row("score", "8", 60), row("score", "5", 25), row("score", "1", 15),
  row("reason", "ua_mismatch", 30), row("reason", "missing_accept", 20),
  row("pair", "missing_accept|ua_mismatch", 18),
  row("asn", "datacenter|likely_bot", 15), row("asn", "other|likely_human", 60), row("asn", "other|suspicious", 25),
  row("interaction", "likely_human|1", 50), row("interaction", "suspicious|1", 10),
  row("browser", "Chrome 126|macOS|likely_human", 40), row("browser", "HeadlessChrome|Linux|likely_bot", 15),
  row("browser", "Firefox 130|Windows|suspicious", 25), row("browser", "Safari 19|macOS|likely_human", 20),
  row("check", "Request profile|checked", 100), row("check", "Datacenter pattern|checked", 99),
  row("country", "GB", 40), row("country", "US", 30)
];

describe("buildInsights", () => {
  const out = buildInsights(rows, 30, NOW);

  it("labels every card with sample, window, date and the sample note", () => {
    expect(out.cards.length).toBeGreaterThanOrEqual(8);
    for (const card of out.cards) {
      expect(card.window_days).toBe(30);
      expect(card.as_of).toBe("2026-11-25");
      expect(card.sample).toBeGreaterThan(0);
      expect(card.quote).toContain("n = ");
      expect(card.quote).toContain("last 30 days");
      expect(card.quote).toContain(SAMPLE_LABEL);
    }
  });

  it("computes the figures from the aggregates", () => {
    const get = (id) => out.cards.find((c) => c.id === id);
    expect(get("reasons").data.reasons[0]).toEqual({ id: "ua_mismatch", runs: 30, share: 30 });
    expect(get("verdicts").headline).toContain("60%");
    expect(get("pairs").data.pairs[0]).toMatchObject({ a: "missing_accept", b: "ua_mismatch", runs: 18 });
    expect(get("datacenter").data.datacenter.find((d) => d.class === "likely_bot").share).toBe(100);
    expect(get("falsealarm").data).toMatchObject({ completed: 60, flagged: 10 });
    expect(get("falsealarm").quote).toContain("n = 60");
    expect(get("browsers").data.overall_flagged_share).toBe(40);
  });

  it("leaves reasons that score no points out of the tell cards", () => {
    const info = buildInsights([
      ...rows,
      row("reason", "third_party_cookies_blocked", 70), row("reason", "do_not_track_on", 40),
      row("pair", "do_not_track_on|third_party_cookies_blocked", 35),
      row("pair", "third_party_cookies_blocked|ua_mismatch", 25)
    ], 30, NOW);
    const get = (id) => info.cards.find((c) => c.id === id);
    expect(get("reasons").data.reasons.map((r) => r.id)).toEqual(["ua_mismatch", "missing_accept"]);
    expect(get("reasons").headline).toContain("ua_mismatch");
    expect(get("pairs").data.pairs.map((p) => `${p.a}|${p.b}`)).toEqual(["missing_accept|ua_mismatch"]);
  });

  it("ranks standouts by excess over the overall rate, with no cut-off", () => {
    const standouts = out.cards.find((c) => c.id === "standouts").data.standouts;
    const headless = standouts.find((s) => s.cohort === "HeadlessChrome on Linux");
    expect(headless.excess).toBeGreaterThan(0);
    expect(standouts.find((s) => s.excess < 0)).toBeTruthy();
    const sizes = standouts.map((s) => Math.abs(s.excess));
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
  });

  it("returns an empty state without data", () => {
    expect(buildInsights([], 30, NOW)).toMatchObject({ empty: true, cards: [], sample: 0 });
  });

  it("starts a window on the right day", () => {
    expect(windowStart(NOW, 7)).toBe("2026-11-19");
  });

  it("paints the share image background past the card, at the same size", () => {
    const root = shareCardSvg(out.cards[0]).match(/^<svg [^>]*>/)[0];
    expect(root).toContain('style="background:#1E2117"');
    expect(root).toContain('width="1200" height="630" viewBox="0 0 1200 630"');
  });

  it("renders an escaped share image", () => {
    const svg = shareCardSvg({ ...out.cards[0], headline: 'A <b>"quote"</b> & more' });
    expect(svg).toContain("&lt;b&gt;");
    expect(svg).not.toContain("<b>");
    expect(svg).toContain("#1E2117");
    expect(svg).toContain(SAMPLE_LABEL);
  });
});

describe("placeInCrowd", () => {
  it("places a score by the histogram", () => {
    const histogram = Array.from({ length: 10 }, (_, bucket) => ({ bucket, runs: bucket === 8 ? 60 : bucket === 5 ? 25 : bucket === 1 ? 15 : 0 }));
    expect(placeInCrowd(85, histogram)).toBe(70);
    expect(placeInCrowd(55, histogram)).toBe(28);
    expect(placeInCrowd(NaN, histogram)).toBeNull();
    expect(placeInCrowd(50, histogram.map((b) => ({ ...b, runs: 0 })))).toBeNull();
  });
});

describe("insights routes", () => {
  it("serves cards from stored aggregates and rejects other windows", async () => {
    const d1 = createD1();
    const env = createWorkerEnv({ REPORTS: d1, RAW: createR2() });
    const T0 = new Date();
    T0.setUTCMinutes(0, 0, 0);
    T0.setUTCHours(T0.getUTCHours() - 2);
    const body = { schema_version: 1, verdict: { score: 40, classification: "likely_bot", risk: "high", reasons: [{ id: "ua_mismatch", severity: "high", points: 30 }] }, server: { userAgent: "x", cf: { country: "gb" } }, client: {}, detections: [] };
    await persistReport(env, body, "3f1c2a84-5b6d-4e7f-8a9b-000000000001", T0);
    await compactReports(env, new Date());
    await refreshInsights(env, new Date());
    const scans = () => d1.queries.filter((q) => /FROM agg_counts/.test(q)).length;
    const before = scans();
    const get = (path) => worker.fetch(new Request(`https://t.example${path}`, { headers: { "cf-connecting-ip": "203.0.113.5" } }), env, {});
    const ok = await (await get("/api/insights?window=7")).json();
    expect(ok.enabled).toBe(true);
    expect(ok.sample).toBe(1);
    expect(Date.now() - new Date(ok.built_at).getTime()).toBeLessThan(60000);
    expect(ok.cards.find((c) => c.id === "reasons").data.reasons[0].id).toBe("ua_mismatch");
    expect((await get("/api/insights?window=5")).status).toBe(400);
    const svg = await get("/insights/card/reasons.svg?window=7");
    expect(svg.headers.get("content-type")).toContain("image/svg+xml");
    expect((await get("/insights/card/nope.svg?window=7")).status).toBe(404);
    // Requests never scan the aggregates, and a second refresh inside six hours does nothing.
    expect(scans()).toBe(before);
    expect(await refreshInsights(env, new Date())).toMatchObject({ skipped: "fresh" });
  });

  it("skips inside the six-hour window, rebuilds after it, and skips when there is no database", async () => {
    const env = createWorkerEnv({ REPORTS: createD1(), RAW: createR2() });
    const first = new Date("2026-11-25T10:00:00.000Z");
    await refreshInsights(env, first);
    const scans = () => env.REPORTS.queries.filter((q) => /FROM agg_counts/.test(q)).length;
    const before = scans();
    const second = new Date(first.getTime() + 60 * 1000);
    expect(await refreshInsights(env, second)).toMatchObject({ skipped: "fresh" });
    expect(scans()).toBe(before);
    const third = new Date(first.getTime() + 7 * 3600 * 1000);
    expect(await refreshInsights(env, third)).toMatchObject({ built: 3 });
    expect(scans()).toBeGreaterThan(before);
    expect((await env.REPORTS.prepare("SELECT built_at FROM insights_snapshot WHERE window = 90").first()).built_at).toBe(third.toISOString());
    expect(await refreshInsights({}, third)).toEqual({ skipped: "no-db" });
  });

  it("answers empty before the first build, without a scan", async () => {
    const d1 = createD1();
    const env = createWorkerEnv({ REPORTS: d1, RAW: createR2() });
    const response = await worker.fetch(new Request("https://t.example/api/insights?window=7"), env, {});
    expect(await response.json()).toMatchObject({ enabled: true, empty: true });
    expect(d1.queries.filter((q) => /FROM agg_counts/.test(q))).toHaveLength(0);
  });

  it("puts exactly one cast image on each share card", () => {
    for (const id of ["reasons", "verdicts", "pairs", "datacenter", "falsealarm", "browsers", "checks", "countries", "standouts"]) {
      const svg = shareCardSvg({ id, title: "T", headline: "A headline", sample: 1, window_days: 7, as_of: "2026-11-27" });
      expect((svg.match(/<image /g) || []).length).toBe(1);
    }
    expect(shareCardSvg({ id: "unknown", title: "T", headline: "A headline", sample: 1, window_days: 7, as_of: "2026-11-27" })).not.toContain("<image ");
  });

  it("ends a long share headline with an ellipsis", () => {
    const svg = shareCardSvg({ id: "x", title: "T", headline: "word ".repeat(80), sample: 1, window_days: 7, as_of: "2026-11-25" });
    expect(svg).toContain("...");
    expect((svg.match(/font-size="52"/g) || []).length).toBe(5);
  });

  it("answers empty without storage", async () => {
    const response = await worker.fetch(new Request("https://t.example/api/insights?window=30"), createWorkerEnv(), {});
    expect(await response.json()).toMatchObject({ enabled: false, empty: true });
  });
});

describe("burst capping (#123)", () => {
  it("caps a flooding day so one burst cannot move a card", () => {
    const days = ["2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"];
    const base = days.flatMap((day) => [
      row("total", "all", 10, day),
      row("reason", "ua_mismatch", 6, day),
      row("reason", "missing_accept", 4, day),
      row("class", "likely_human", 10, day),
      row("score", "8", 10, day)
    ]);
    const burst = [
      row("total", "all", 500, "2026-11-24"),
      row("reason", "crafted_x", 500, "2026-11-24"),
      row("class", "likely_human", 500, "2026-11-24"),
      row("score", "9", 500, "2026-11-24")
    ];
    const out = buildInsights([...base, ...burst], 30, NOW);
    const reasons = out.cards.find((c) => c.id === "reasons").data.reasons;
    expect(reasons[0].id).toBe("ua_mismatch");
    expect(reasons.find((r) => r.id === "crafted_x").runs).toBeLessThanOrEqual(30);
    expect(out.capped_days).toEqual([{ day: "2026-11-24", observed: 500, kept: 30 }]);
    expect(out.sample).toBe(100);
  });

  it("keeps split rows adding up to their class and check totals on a capped day", () => {
    const cells = new Map();
    const bump = (day, dim, k) => {
      const id = `${day}\u0000${dim}\u0000${k}`;
      cells.set(id, (cells.get(id) || 0) + 1);
    };
    const run = (received_day, i) => aggregateRow({
      received_day,
      classification: ["likely_human", "suspicious", "likely_bot"][i % 3],
      score: (i % 10) * 10,
      ua_family: `Browser ${i % 7}`,
      country: `C${i % 11}`,
      asn_class: i % 4 ? "datacenter" : "other",
      interaction_completed: i % 2,
      detections: JSON.stringify([{ name: "Request profile", status: i % 5 ? "checked" : "flagged" }])
    }, bump);
    for (const day of ["2026-11-20", "2026-11-21", "2026-11-22"]) {
      for (let i = 0; i < 25; i += 1) run(day, i);
    }
    for (let i = 0; i < 211; i += 1) run("2026-11-24", i);
    const out = buildInsights([...cells].map(([id, n]) => {
      const [day, dim, k] = id.split("\u0000");
      return row(dim, k, n, day);
    }), 30, NOW);

    const data = (id) => out.cards.find((c) => c.id === id).data;
    const sum = (list, field = "runs") => list.reduce((total, item) => total + item[field], 0);
    const { classes, histogram } = data("verdicts");
    expect(out.sample).toBe(150);
    expect(sum(classes)).toBe(150);
    expect(sum(histogram)).toBe(150);
    expect(sum(data("countries").countries)).toBe(150);
    expect(sum(data("browsers").browsers)).toBe(150);
    expect(Object.fromEntries(data("datacenter").datacenter.map((d) => [d.class, d.runs])))
      .toEqual(Object.fromEntries(classes.map((c) => [c.class, c.runs])));
    const flagged = sum(classes.filter((c) => c.class !== "likely_human"));
    expect(sum(data("browsers").browsers, "flagged")).toBe(flagged);
    expect(sum(data("checks").checks)).toBe(150);
  });

  it("leaves a normal day alone", () => {
    const out = buildInsights(rows, 30, NOW);
    expect(out.capped_days).toBeUndefined();
    expect(out.sample).toBe(100);
  });
});

describe("the hourly job and the insights report", () => {
  const T0 = new Date("2026-11-25T10:30:00Z");
  const T1 = new Date("2026-11-25T11:05:00Z");
  const body = { schema_version: 1, verdict: { score: 40, classification: "likely_bot", risk: "high", reasons: [{ id: "ua_mismatch", severity: "high", points: 30 }] }, server: { userAgent: "x", cf: { country: "gb" } }, client: {}, detections: [] };
  const built = async (env) => (await env.REPORTS.prepare("SELECT built_at FROM insights_snapshot WHERE window = 30").first())?.built_at;

  it("rebuilds the report when compaction throws, and still fails the run", async () => {
    const r2 = createR2();
    r2.put = async () => { throw new Error("R2 put refused"); };
    const env = createWorkerEnv({ REPORTS: createD1(), RAW: r2 });
    await persistReport(env, body, "3f1c2a84-5b6d-4e7f-8a9b-000000000002", T0);
    await expect(worker.scheduled({ scheduledTime: T1.getTime() }, env, { waitUntil() {} })).rejects.toThrow("R2 put refused");
    expect(await built(env)).toBe(T1.toISOString());
  });

  it("rebuilds the report on the next six-hour mark with no new reports", async () => {
    const env = createWorkerEnv({ REPORTS: createD1(), RAW: createR2() });
    await worker.scheduled({ scheduledTime: T1.getTime() }, env, { waitUntil() {} });
    const next = new Date(T1.getTime() + 6 * 3600 * 1000);
    await worker.scheduled({ scheduledTime: next.getTime() }, env, { waitUntil() {} });
    expect(await built(env)).toBe(next.toISOString());
    const stored = JSON.parse((await env.REPORTS.prepare("SELECT payload FROM insights_snapshot WHERE window = 30").first()).payload);
    expect(stored).toMatchObject({ built_at: next.toISOString(), as_of: "2026-11-25", empty: true });
  });
});
