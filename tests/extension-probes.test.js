import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { EXTENSION_PROBE_CATALOG } from "../public/generated/extension-probes.js";
import { selectExtensionProbes } from "../public/collect-extensions.js";
import { buildExtensionProbeModule } from "../scripts/build-extension-probes.mjs";
import { refreshExtensionProbes, resourceListed, validateExtensionProbeCatalog } from "../scripts/refresh-extension-probes.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const schema = JSON.parse(readFileSync(new URL("../schemas/extension-probes.schema.json", import.meta.url), "utf8"));
const catalog = JSON.parse(readFileSync(new URL("../schemas/extension-probes.json", import.meta.url), "utf8"));
const fixturesDir = fileURLToPath(new URL("./fixtures/extension-probes/", import.meta.url));

const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const EDGE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0";
const GRAMMARLY_CHROME = "kbfnbcaeplbcioakkpcpgfkobkghlhen";
const GRAMMARLY_EDGE = "cnlefmmeadmemmdciolhbnfeacpdfbkd";
const TRANSLATE_CHROME = "aapbdbdomjkkjkaonfhkkikfgjllcleb";

function probe(overrides) {
  return {
    product_id: "fixture-tool",
    display_name: "Fixture",
    category: "developer",
    store: "chrome",
    browser_family: "chromium",
    extension_id: "a".repeat(32),
    resource_path: "icons/128.png",
    method: "image",
    display_only: true,
    source_url: "https://example.com/listing",
    last_verified: "2026-11-30",
    ...overrides
  };
}

function catalogOf(probes, maxProbes = 32) {
  return {
    catalog_version: "1.0.0",
    probe_timeout_ms: 900,
    batch_size: 4,
    max_probes: maxProbes,
    global_budget_ms: 4000,
    probes
  };
}

describe("extension probe catalog", () => {
  it("validates the curated catalog", () => {
    const result = validateExtensionProbeCatalog(catalog, schema);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(catalog.catalog_version).toBe("1.1.0");
    const categories = {
      "google-translate": "translator",
      grammarly: "writing_assistant",
      languagetool: "writing_assistant",
      lastpass: "password_manager",
      "react-developer-tools": "developer",
      "ublock-origin": "content_blocker",
      metamask: "wallet",
      "dark-reader": "appearance",
      "1password": "password_manager",
      bitwarden: "password_manager",
      blowhorn: "developer"
    };
    for (const entry of catalog.probes) {
      expect(entry.category, entry.product_id).toBe(categories[entry.product_id]);
    }
    expect(catalog.probe_timeout_ms).toBe(900);
    expect(catalog.max_probes).toBe(32);
    expect(catalog.probes.length).toBeLessThanOrEqual(catalog.max_probes);
    expect(EXTENSION_PROBE_CATALOG).toEqual(catalog);
  });

  it("rejects fields that are not in the schema", () => {
    const extra = { ...catalog, probes: catalog.probes.map((entry) => ({ ...entry })) };
    extra.imported_from = "somewhere else";
    expect(validateExtensionProbeCatalog(extra, schema).ok).toBe(false);
  });

  it("keeps Edge paths carried from the Chrome row and has no Edge Google Translate id", () => {
    const row = (store, productId) => catalog.probes.find((entry) => entry.store === store && entry.product_id === productId);
    for (const productId of ["grammarly", "ublock-origin", "bitwarden", "1password", "metamask", "dark-reader", "lastpass", "languagetool", "react-developer-tools"]) {
      expect(row("edge", productId).resource_path).toBe(row("chrome", productId).resource_path);
      expect(row("edge", productId).method).toBe(row("chrome", productId).method);
    }
    expect(row("edge", "google-translate")).toBeUndefined();
    expect(row("chrome", "google-translate").extension_id).toBe(TRANSLATE_CHROME);
    const keys = catalog.probes.map((entry) => `${entry.store}:${entry.extension_id}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // Intent (issue 811, captain): Tells looks for any static file of the Blowhorn extension, which must expose none.
  it("probes Blowhorn's own extension id on Chrome", () => {
    const blowhorn = catalog.probes.filter((entry) => entry.product_id === "blowhorn");
    expect(blowhorn).toHaveLength(1);
    expect(blowhorn[0]).toMatchObject({ store: "chrome", extension_id: "fcflpiagmpcfifgknledeknedfopnapf", resource_path: "manifest.json" });
    expect(selectExtensionProbes(catalog, { userAgent: CHROME_UA }).probes.map((entry) => entry.extension_id)).toContain(blowhorn[0].extension_id);
  });

  it("regenerates the public module byte-for-byte", () => {
    const committed = readFileSync(new URL("../public/generated/extension-probes.js", import.meta.url), "utf8");
    expect(buildExtensionProbeModule()).toBe(committed);
  });
});

describe("extension probe selection", () => {
  it("selects only Chrome ids for a Chrome UA", () => {
    const selected = selectExtensionProbes(catalog, { userAgent: CHROME_UA });
    const ids = selected.probes.map((entry) => entry.extension_id);
    expect(selected).toMatchObject({ browserFamily: "chromium", idProbing: "ran" });
    expect(ids).toContain(GRAMMARLY_CHROME);
    expect(ids).not.toContain(GRAMMARLY_EDGE);
    expect(selected.probes.every((entry) => entry.store === "chrome")).toBe(true);
  });

  it("selects Edge ids and the Chrome Google Translate id for an Edge UA", () => {
    const selected = selectExtensionProbes(catalog, { userAgent: EDGE_UA });
    const ids = selected.probes.map((entry) => entry.extension_id);
    expect(selected).toMatchObject({ browserFamily: "edge", idProbing: "ran" });
    expect(ids).toContain(GRAMMARLY_EDGE);
    expect(ids).toContain(TRANSLATE_CHROME);
    expect(selected.probes.some((entry) => entry.product_id === "google-translate" && entry.store === "edge")).toBe(false);
    expect(selected.probes.length).toBeLessThanOrEqual(catalog.max_probes);
  });

  it("refuses a list larger than max_probes", () => {
    const over = { ...catalog, max_probes: 1 };
    expect(selectExtensionProbes(over, { userAgent: CHROME_UA })).toMatchObject({
      idProbing: "refused",
      probes: []
    });
    const refreshed = refreshExtensionProbes({ catalog: over, schema });
    expect(refreshed.ok).toBe(false);
    expect(refreshed.errors.join(" ")).toMatch(/max_probes/);
    expect(refreshed.probes).toHaveLength(catalog.probes.length);
  });
});

describe("extension probe refresh tool", () => {
  const presentId = "a".repeat(32);
  const missingId = "b".repeat(32);
  const unknownId = "c".repeat(32);

  it("flags a fixture manifest that dropped the path and accepts one that still lists it", () => {
    const curated = catalogOf([
      probe({ product_id: "fixture-present", extension_id: presentId, resource_path: "icons/128.png" }),
      probe({ product_id: "fixture-missing", extension_id: missingId, resource_path: "icons/128.png" })
    ]);
    const result = refreshExtensionProbes({
      catalog: curated,
      schema,
      fixturesDir,
      additions: [{ store: "chrome", extension_id: unknownId, product_id: "not-curated" }]
    });

    expect(result.stale.map((row) => row.extension_id)).toEqual([missingId]);
    expect(result.stale[0].reason).toMatch(/web_accessible_resources/);
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain(unknownId);
    expect(result.errors.join(" ")).toMatch(/not in the curated catalog/);
    expect(result.ignored).toContain(unknownId);
    expect(result.probes.map((entry) => entry.extension_id)).toEqual([presentId, missingId]);
  });

  it("reads a local source_manifest_url and does not fetch an http manifest", () => {
    const presentPath = fileURLToPath(new URL("./fixtures/extension-probes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json", import.meta.url));
    const missingPath = fileURLToPath(new URL("./fixtures/extension-probes/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.json", import.meta.url));
    const present = refreshExtensionProbes({
      catalog: catalogOf([probe({ extension_id: "d".repeat(32), source_manifest_url: presentPath })]),
      schema
    });
    const missing = refreshExtensionProbes({
      catalog: catalogOf([probe({ extension_id: "e".repeat(32), source_manifest_url: missingPath })]),
      schema
    });
    expect(present.ok).toBe(true);
    expect(present.stale).toEqual([]);
    expect(missing.stale).toHaveLength(1);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("should not fetch"));
    const remote = refreshExtensionProbes({
      catalog: catalogOf([probe({ extension_id: "f".repeat(32), source_manifest_url: "https://example.invalid/manifest.json" })]),
      schema
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(remote.stale).toEqual([]);
    expect(remote.notes.join(" ")).toMatch(/not fetched offline/);
    fetchSpy.mockRestore();
  });

  it("does not import fixture ids into the real catalog", () => {
    const result = refreshExtensionProbes({ catalog, schema, fixturesDir });
    expect(result.ok).toBe(true);
    expect(result.stale).toEqual([]);
    expect(result.probes.map((entry) => entry.extension_id)).toEqual(catalog.probes.map((entry) => entry.extension_id));
    expect(result.ignored).toEqual(expect.arrayContaining([presentId, missingId, unknownId]));
  });

  it("exits cleanly for the curated catalog", () => {
    const cli = spawnSync(process.execPath, ["scripts/refresh-extension-probes.mjs"], { cwd: root, encoding: "utf8" });
    expect(cli.status).toBe(0);
    expect(JSON.parse(cli.stdout).probes).toBe(catalog.probes.length);
  });
});

describe("resource paths in a manifest", () => {
  it("matches a string list and a manifest v3 resources list", () => {
    expect(resourceListed({ web_accessible_resources: ["icons/128.png"] }, "icons/128.png")).toBe(true);
    expect(resourceListed({
      web_accessible_resources: [{ resources: ["icons/128.png"], matches: ["<all_urls>"] }]
    }, "/icons/128.png")).toBe(true);
    expect(resourceListed({
      web_accessible_resources: [{ resources: ["other.html"], matches: ["<all_urls>"] }]
    }, "icons/128.png")).toBe(false);
  });
});
