import { describe, expect, it } from "vitest";
import worker from "../src/worker.js";
import { persistReport } from "../src/report-catalog.js";
import { BUDGET } from "../src/report-budget.js";
import { extensionCounters, EXTENSION_MAX_PRODUCTS, PRODUCTS } from "../src/extension-counts.js";
import { buildInsights, shareCardSvg, weekStart, EXTENSION_MIN_RUNS } from "../src/insights.js";
import { createWorkerEnv } from "./worker-env.js";
import { createD1, createR2 } from "./d1-sqlite.js";

const T0 = new Date("2026-11-25T10:30:00Z");
const uuid = (n) => `3f1c2a84-5b6d-4e7f-8a9b-${String(n).padStart(12, "0")}`;

function extensions({ results = [], markers = [], wallets = [], method = "both", enabled = true, markersChecked = 3 } = {}) {
  return {
    catalog_version: "1.1.0", enabled, method, checked: results.length, detectedCount: 0, results,
    markers: { catalog_version: "1.0.0", settle_ms: 1500, checked: markersChecked, detected: markers, wallets }
  };
}
const file = (product_id) => ({ name: product_id, kind: "style", detected: true, url: "chrome-extension://abc/x.css", product_id, store: "chrome" });
const marker = (product_id) => ({ product_id, name: product_id, category: "writing_assistant", method: "body_attribute", marker: "data-x" });

function report(ext) {
  return {
    schema_version: 1,
    verdict: { score: 90, classification: "likely_human", risk: "low", reasons: [] },
    server: { userAgent: "Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36", cf: { country: "gb" } },
    client: { surfaces: ext === undefined ? {} : { extensions: ext } },
    detections: []
  };
}

function setup() {
  const d1 = createD1();
  return { d1, env: createWorkerEnv({ REPORTS: d1, RAW: createR2() }) };
}

const counters = (d1) => Object.fromEntries(d1.db.prepare("SELECT dim, k, n FROM agg_counts WHERE dim IN ('ext', 'extrun') ORDER BY dim, k").all().map((r) => [`${r.dim}:${r.k}`, r.n]));

describe("extension counters at ingest", () => {
  it("counts a stored run once per product, and the run once", async () => {
    const { env, d1 } = setup();
    // grammarly is in both catalogs: one run counts it once.
    await persistReport(env, report(extensions({ results: [file("grammarly")], markers: [marker("grammarly"), marker("quillbot")] })), uuid(1), T0);
    await persistReport(env, report(extensions({ results: [file("grammarly")] })), uuid(2), T0);
    expect(counters(d1)).toEqual({ "ext:grammarly": 2, "ext:quillbot": 1, "extrun:all": 2 });
  });

  it("counts a run that checked and found nothing in the denominator only", async () => {
    const { env, d1 } = setup();
    await persistReport(env, report(extensions()), uuid(1), T0);
    expect(counters(d1)).toEqual({ "extrun:all": 1 });
  });

  it("adds nothing for a run with no extension checks", async () => {
    const { env, d1 } = setup();
    await persistReport(env, report(undefined), uuid(1), T0);
    await persistReport(env, report(extensions({ enabled: false, method: "none", markersChecked: 0 })), uuid(2), T0);
    expect(counters(d1)).toEqual({});
  });

  it("does not count a retried run twice", async () => {
    const { env, d1 } = setup();
    const body = report(extensions({ results: [file("grammarly")] }));
    expect(await persistReport(env, body, uuid(1), T0)).toBe("stored");
    expect(await persistReport(env, body, uuid(1), T0)).toBe("stored");
    expect(counters(d1)).toEqual({ "ext:grammarly": 1, "extrun:all": 1 });
    expect(d1.db.prepare("SELECT d1_writes n FROM ledger").get().n).toBe(BUDGET.writesPerReport + 2);
  });

  it("rolls the counters back with the run when the batch fails", async () => {
    const { env, d1 } = setup();
    d1.stats.failBatchAt = 2;
    expect(await persistReport(env, report(extensions({ results: [file("grammarly")] })), uuid(1), T0)).toBe(false);
    expect(d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
    expect(counters(d1)).toEqual({});
  });

  it("adds the counter rows to the budget ledger", async () => {
    const { env, d1 } = setup();
    await persistReport(env, report(extensions({ results: [file("grammarly")], markers: [marker("quillbot")] })), uuid(1), T0);
    expect(d1.db.prepare("SELECT d1_writes n FROM ledger").get().n).toBe(BUDGET.writesPerReport + 3);
  });

  it("counts at most EXTENSION_MAX_PRODUCTS products a run, in id order, and drops the rest", async () => {
    const ids = ["1password", "bitwarden", "blowhorn", "dark-reader", "grammarly", "lastpass"];
    expect(EXTENSION_MAX_PRODUCTS).toBe(5);
    const writes = async (list) => {
      const { env, d1 } = setup();
      // Reversed, so the order in the report does not decide which are kept.
      await persistReport(env, report(extensions({ results: [...list].reverse().map(file) })), uuid(1), T0);
      return { counted: counters(d1), n: d1.db.prepare("SELECT d1_writes n FROM ledger").get().n };
    };
    const kept = { ...Object.fromEntries(ids.slice(0, 5).map((id) => [`ext:${id}`, 1])), "extrun:all": 1 };
    expect(await writes(ids.slice(0, 4))).toMatchObject({ n: BUDGET.writesPerReport + 5 });
    expect(await writes(ids.slice(0, 5))).toEqual({ counted: kept, n: BUDGET.writesPerReport + 6 });
    expect(await writes(ids)).toEqual({ counted: kept, n: BUDGET.writesPerReport + 6 });
  });

  it("caps the writes of a run that names the whole catalog", async () => {
    const { env, d1 } = setup();
    const all = [...PRODUCTS.keys()];
    await persistReport(env, report(extensions({ results: all.map(file), markers: all.map(marker) })), uuid(1), T0);
    expect(d1.db.prepare("SELECT d1_writes n FROM ledger").get().n).toBe(BUDGET.writesPerReport + 1 + EXTENSION_MAX_PRODUCTS);
  });

  it("counts nothing in count mode", async () => {
    const { env, d1 } = setup();
    d1.db.prepare("INSERT INTO ledger (period, accepted) VALUES ('2026-11-25', ?)").run(Math.ceil(0.96 * BUDGET.dailyReports));
    expect(await persistReport(env, report(extensions({ results: [file("grammarly")] })), uuid(1), T0)).toBe("counted");
    expect(counters(d1)).toEqual({});
  });

  it("never keys on visitor text: unknown names, wallets, ids and urls are dropped", async () => {
    const { env, d1 } = setup();
    const hostile = extensions({
      results: [file("not-in-any-catalog"), { ...file("grammarly"), detected: false }, { name: "kbfnbcaeplbcioakkpcpgfkobkghlhen", kind: "style", detected: true, url: "chrome-extension://kbfnbcaeplbcioakkpcpgfkobkghlhen/a.css" }],
      markers: [marker("<script>alert(1)</script>"), marker("__proto__")],
      wallets: [{ name: "Evil Wallet", rdns: "io.evil.wallet" }]
    });
    await persistReport(env, report(hostile), uuid(1), T0);
    expect(counters(d1)).toEqual({ "extrun:all": 1 });
    const dump = JSON.stringify(d1.db.prepare("SELECT * FROM agg_counts").all()) + JSON.stringify(d1.db.prepare("SELECT * FROM reports").all());
    for (const text of ["Evil Wallet", "io.evil", "kbfnbcaeplbcioakkpcpgfkobkghlhen", "chrome-extension", "grammarly", "not-in-any-catalog"]) expect(dump).not.toContain(text);
  });

  it("puts nothing about extensions on the row", async () => {
    const { env, d1 } = setup();
    await persistReport(env, report(extensions({ results: [file("grammarly")] })), uuid(1), T0);
    expect(JSON.stringify(d1.db.prepare("SELECT * FROM reports").all())).not.toMatch(/grammarly|extension/i);
  });

  it("keeps the product probe and marker catalogs apart", () => {
    // A marker row can only name a marker product, and a probe row only a probe product.
    expect(extensionCounters(report(extensions({ markers: [marker("google-translate")] }))).products).toEqual([]);
    expect(extensionCounters(report(extensions({ results: [file("quillbot")] }))).products).toEqual([]);
  });
});

describe("opt-out through the Worker", () => {
  const post = async (env, headers) => {
    const pending = [];
    const response = await worker.fetch(new Request("https://t.example/api/report", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tells-run": uuid(7), ...headers },
      body: JSON.stringify({ surfaces: { extensions: extensions({ results: [file("grammarly")] }) } })
    }), env, { waitUntil: (promise) => pending.push(promise) });
    await Promise.all(pending);
    return response;
  };

  it("counts a collected run and leaves an opted-out run uncounted", async () => {
    const off = setup();
    expect((await post(off.env, { "x-tells-collect": "off" })).status).toBe(200);
    expect(counters(off.d1)).toEqual({});
    expect(off.d1.db.prepare("SELECT COUNT(*) n FROM reports").get().n).toBe(0);
    const on = setup();
    await post(on.env, {});
    expect(counters(on.d1)).toEqual({ "ext:grammarly": 1, "extrun:all": 1 });
  });
});

describe("the extensions card", () => {
  const NOW = new Date("2026-11-25T12:00:00Z");
  const row = (dim, k, n, day = "2026-11-24") => ({ day, dim, k, n });
  const base = [row("total", "all", 100), row("class", "likely_human", 100), row("score", "9", 100)];
  const card = (rows, days = 30) => buildInsights([...base, ...rows], days, NOW).cards.find((c) => c.id === "extensions");

  it("ranks products by share of runs with checks and says what it is a sample of", () => {
    const c = card([row("extrun", "all", 40), row("ext", "grammarly", 10), row("ext", "quillbot", 20)]);
    expect(c.data.products.map((p) => [p.id, p.name, p.runs, p.share])).toEqual([["quillbot", "QuillBot", 20, 50], ["grammarly", "Grammarly", 10, 25]]);
    expect(c.sample).toBe(40);
    expect(c.quote).toContain("n = 40 runs");
    expect(c.data.note).toMatch(/Chromium/);
    expect(c.data.note).toMatch(/not proof/);
  });

  it("shows a product only from 5 runs in the window", () => {
    const c = card([row("extrun", "all", 40), row("ext", "grammarly", EXTENSION_MIN_RUNS - 1), row("ext", "quillbot", EXTENSION_MIN_RUNS)]);
    expect(c.data.products.map((p) => p.id)).toEqual(["quillbot"]);
    expect(card([row("extrun", "all", 40), row("ext", "grammarly", 4)])).toBeUndefined();
    expect(card([row("extrun", "all", 40)])).toBeUndefined();
  });

  it("adds a product's days together before it applies the floor", () => {
    const c = card([row("extrun", "all", 10, "2026-11-23"), row("extrun", "all", 10, "2026-11-24"), row("ext", "grammarly", 3, "2026-11-23"), row("ext", "grammarly", 3, "2026-11-24")]);
    expect(c.data.products[0]).toMatchObject({ id: "grammarly", runs: 6, share: 30 });
  });

  it("ignores keys that are in neither catalog", () => {
    const c = card([row("extrun", "all", 40), row("ext", "Evil Wallet", 30), row("ext", "grammarly", 8)]);
    expect(c.data.products.map((p) => p.id)).toEqual(["grammarly"]);
  });

  it("builds a by-week view from the same totals", () => {
    const c = card([
      row("extrun", "all", 10, "2026-11-17"), row("ext", "grammarly", 5, "2026-11-17"),
      row("extrun", "all", 20, "2026-11-24"), row("ext", "grammarly", 10, "2026-11-24"), row("ext", "quillbot", 2, "2026-11-24")
    ]);
    expect(c.data.weeks).toEqual([
      { week: "2026-11-16", runs: 10, products: [{ id: "grammarly", runs: 5, share: 50 }] },
      { week: "2026-11-23", runs: 20, products: [{ id: "grammarly", runs: 10, share: 50 }] }
    ]);
    expect(weekStart("2026-11-29")).toBe("2026-11-23");
  });

  // Grammarly is found 20 times in both, split over two weeks as given. QuillBot has no week below the floor.
  const split = (first, second) => {
    const rows = [
      row("extrun", "all", 30, "2026-11-17"), row("ext", "quillbot", 6, "2026-11-17"), row("ext", "grammarly", first, "2026-11-17"),
      row("extrun", "all", 30, "2026-11-24"), row("ext", "quillbot", 7, "2026-11-24"), row("ext", "grammarly", second, "2026-11-24")
    ];
    return buildInsights([...base, ...rows], 30, NOW);
  };

  it("does not let a hidden week be worked out from the window total and the shown weeks", () => {
    const built = split(EXTENSION_MIN_RUNS - 1, 21 - EXTENSION_MIN_RUNS);
    const { data } = built.cards.find((c) => c.id === "extensions");
    expect(data.products.find((p) => p.id === "grammarly").runs).toBe(20);
    expect(data.weeks.map((w) => w.products.map((p) => p.id))).toEqual([["quillbot"], ["quillbot"]]);
    expect(built.extensions.weeks).toEqual(data.weeks);
    // The same total with another hidden count gives the same payload, so nothing in it depends on that count.
    for (let hidden = 1; hidden < EXTENSION_MIN_RUNS; hidden++) expect(split(hidden, 20 - hidden)).toEqual(built);
  });

  it("shows every week of a product at the floor, and one with a week that did not find it", () => {
    const weeks = (built) => built.extensions.weeks.map((w) => w.products.find((p) => p.id === "grammarly")?.runs);
    expect(weeks(split(EXTENSION_MIN_RUNS, 20 - EXTENSION_MIN_RUNS))).toEqual([5, 15]);
    expect(weeks(split(0, 20))).toEqual([undefined, 20]);
  });

  it("has share-card art and an escaped image", () => {
    const c = card([row("extrun", "all", 40), row("ext", "grammarly", 10)]);
    const svg = shareCardSvg(c);
    expect((svg.match(/<image /g) || []).length).toBe(1);
    expect(svg).toContain("EXTENSIONS FOUND");
  });
});

describe("the extensions report block", () => {
  it("counts runs with checks even when no product has enough to be listed", () => {
    const rows = [
      { day: "2026-11-24", dim: "total", k: "all", n: 2 },
      { day: "2026-11-24", dim: "extrun", k: "all", n: 2 },
      { day: "2026-11-24", dim: "ext", k: "grammarly", n: 1 },
      { day: "2026-11-23", dim: "total", k: "all", n: 1 }
    ];
    const built = buildInsights(rows, 30, T0);
    expect(built.extensions).toMatchObject({ runs_with_checks: 2, since: "2026-11-24", products: [], min_runs: EXTENSION_MIN_RUNS });
    expect(built.cards.find((card) => card.id === "extensions")).toBeUndefined();
    expect(buildInsights([], 30, T0).extensions).toMatchObject({ runs_with_checks: 0, since: null });
  });
});
