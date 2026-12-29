// The extension tracker's ingest side (blowhorn-ai/tells#207). A stored run adds daily counters to agg_counts and
// nothing else: one for "this run reported extension checks" and one per product found. Keys are product ids from
// the two catalogs below, never text from the visitor: a wallet's self-reported name, an id, a URL or a marker
// string is not a key, so an id that is in neither catalog is dropped. Nothing about extensions goes on the
// reports row or into R2.

import probes from "../schemas/extension-probes.json" with { type: "json" };
import markers from "../schemas/extension-markers.json" with { type: "json" };

export const EXT_RUN_DIM = "extrun";
export const EXT_PRODUCT_DIM = "ext";

const PROBE_IDS = new Set(probes.probes.map((probe) => probe.product_id));
const MARKER_IDS = new Set(markers.markers.map((marker) => marker.product_id));

// product_id -> { name, category }, from the catalogs, for the insights card. Display names are never stored.
export const PRODUCTS = new Map([...probes.probes, ...markers.markers].map((entry) => [entry.product_id, { name: entry.display_name, category: entry.category }]));

// The most products one run can count. Each is a D1 row written, and reports are unauthenticated, so without a limit
// a report naming the whole catalog would use up the daily write budget faster than a real one.
export const EXTENSION_MAX_PRODUCTS = 5;

// What one run adds: { ran, products }. products is sorted by id and holds each catalog product once. Products past
// EXTENSION_MAX_PRODUCTS in that order are not counted. The run itself still is.
export function extensionCounters(report) {
  const ext = report?.client?.surfaces?.extensions;
  if (!ext || typeof ext !== "object" || Array.isArray(ext)) return { ran: false, products: [] };
  const found = new Set();
  if (Array.isArray(ext.results)) {
    for (const row of ext.results) {
      if (row?.detected === true && typeof row.product_id === "string" && PROBE_IDS.has(row.product_id)) found.add(row.product_id);
    }
  }
  if (Array.isArray(ext.markers?.detected)) {
    for (const row of ext.markers.detected) {
      if (typeof row?.product_id === "string" && MARKER_IDS.has(row.product_id)) found.add(row.product_id);
    }
  }
  const probed = ext.enabled === true && ext.method !== undefined && ext.method !== "none";
  const marked = Number.isInteger(ext.markers?.checked) && ext.markers.checked > 0;
  return { ran: probed || marked || found.size > 0, products: [...found].sort().slice(0, EXTENSION_MAX_PRODUCTS) };
}
