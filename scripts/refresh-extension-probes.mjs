// Maintainer tool for schemas/extension-probes.json.
//
// Default (offline): validate the curated catalog, reject a list longer than max_probes,
// and, when a probe has a local source_manifest_url or a fixture manifest, flag a
// resource_path that is no longer in web_accessible_resources.
//
// This tool never crawls the Chrome Web Store or the Edge Add-ons store. HTTP(S)
// manifest URLs are not fetched. It never adds a product or an
// extension id that is not already in the curated catalog. A fixture file whose id is
// not listed is ignored. chrome-extension:// URLs only answer inside a browser that has
// the extension, so this script does not request them.
//
// Edge rows carry the Chrome resource_path for the same product. Re-check those paths
// when a public manifest is available. A miss here means the path is stale in the
// manifest, not that the extension is absent.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_CATALOG = join(root, "schemas/extension-probes.json");
const DEFAULT_SCHEMA = join(root, "schemas/extension-probes.schema.json");

export function validateExtensionProbeCatalog(catalog, schema) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(catalog) === true;
  return {
    ok,
    errors: ok ? [] : validate.errors.map((error) => `${error.instancePath || "/"} ${error.message}`)
  };
}

export function resourceListed(manifest, resourcePath) {
  const wars = manifest?.web_accessible_resources;
  if (!Array.isArray(wars)) return false;
  const wanted = normalizeResourcePath(resourcePath);
  if (!wanted) return false;
  for (const entry of wars) {
    const resources = typeof entry === "string" ? [entry] : entry?.resources;
    if (!Array.isArray(resources)) continue;
    if (resources.some((resource) => normalizeResourcePath(resource) === wanted)) return true;
  }
  return false;
}

function normalizeResourcePath(value) {
  return String(value || "").replace(/^\.?\//, "");
}

function curatedKey(probe) {
  return `${probe?.store}:${probe?.extension_id}`;
}

export function loadFixtureManifests(fixturesDir) {
  if (!fixturesDir) return { byId: new Map(), ids: [] };
  const ids = readdirSync(fixturesDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length));
  const byId = new Map();
  for (const id of ids) {
    byId.set(id, JSON.parse(readFileSync(join(fixturesDir, `${id}.json`), "utf8")));
  }
  return { byId, ids };
}

function readLocalManifest(source) {
  if (typeof source !== "string" || source.length === 0) return null;
  if (/^https?:\/\//i.test(source)) return { remote: true };
  const filePath = source.startsWith("file:") ? fileURLToPath(source) : source;
  if (!existsSync(filePath)) return { missing: true, path: filePath };
  return { manifest: JSON.parse(readFileSync(filePath, "utf8")) };
}

export function refreshExtensionProbes({
  catalog,
  schema,
  fixturesDir = null,
  manifestsById = null,
  additions = null
} = {}) {
  const errors = [];
  const notes = [];
  const stale = [];
  const ignored = [];
  const probes = Array.isArray(catalog?.probes) ? catalog.probes : [];

  if (schema) {
    const validation = validateExtensionProbeCatalog(catalog, schema);
    if (!validation.ok) errors.push(...validation.errors);
  }

  const max = catalog?.max_probes;
  if (!Number.isInteger(max) || probes.length > max) {
    errors.push(`probe list has ${probes.length} entries, above max_probes ${max}`);
  }

  const curatedIds = new Set(probes.map((probe) => curatedKey(probe)));
  const fixtureLoad = manifestsById
    ? { byId: manifestsById instanceof Map ? manifestsById : new Map(Object.entries(manifestsById)), ids: [] }
    : loadFixtureManifests(fixturesDir);

  for (const id of fixtureLoad.ids) {
    const listed = probes.some((probe) => probe.extension_id === id);
    if (!listed) ignored.push(id);
  }

  if (Array.isArray(additions)) {
    for (const entry of additions) {
      if (!curatedIds.has(curatedKey(entry))) {
        errors.push(`refusing to add ${entry?.extension_id}: not in the curated catalog`);
      }
    }
  }

  for (const probe of probes) {
    const fromFixture = fixtureLoad.byId.get(probe.extension_id);
    let manifest = fromFixture || null;
    if (!manifest && probe.source_manifest_url) {
      const local = readLocalManifest(probe.source_manifest_url);
      if (local?.remote) {
        notes.push(`${probe.extension_id}: source_manifest_url not fetched offline`);
      } else if (local?.missing) {
        stale.push(staleRow(probe, "source_manifest_url does not point at a readable manifest"));
      } else if (local?.manifest) {
        manifest = local.manifest;
      }
    }
    if (!manifest) continue;
    if (!resourceListed(manifest, probe.resource_path)) {
      stale.push(staleRow(probe, "resource_path is not in the manifest web_accessible_resources"));
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stale,
    notes,
    ignored,
    probes: probes.map((probe) => ({ ...probe }))
  };
}

function staleRow(probe, reason) {
  return {
    product_id: probe.product_id,
    store: probe.store,
    extension_id: probe.extension_id,
    resource_path: probe.resource_path,
    reason
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      catalog: { type: "string", default: DEFAULT_CATALOG },
      schema: { type: "string", default: DEFAULT_SCHEMA },
      fixtures: { type: "string" }
    }
  });
  const catalog = JSON.parse(readFileSync(values.catalog, "utf8"));
  const schema = JSON.parse(readFileSync(values.schema, "utf8"));
  const result = refreshExtensionProbes({
    catalog,
    schema,
    fixturesDir: values.fixtures || null
  });
  console.log(JSON.stringify({
    ok: result.ok,
    errors: result.errors,
    stale: result.stale,
    notes: result.notes,
    ignored: result.ignored,
    probes: result.probes.length
  }, null, 2));
  process.exit(result.ok && result.stale.length === 0 ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main();
}
