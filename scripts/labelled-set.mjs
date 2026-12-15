// Assembles the labelled calibration set (#117) from fixtures already in the repo, as the
// NDJSON scripts/calibrate.mjs reads: one {"label", "source", "report"} row per line.
//
// Usage: node scripts/labelled-set.mjs [labelled.ndjson]   (stdout when no file is given)
//        pnpm calibrate:labelled                            (builds the set and scores it)
//
// Bot rows are the redacted automation captures in tests/e2e/fixtures/captures (#105),
// grouped by tool for the per-source table. Human rows are the known-good browser reports
// in tests/e2e/fixtures/known-good-browsers.js (#43). Those human rows are constructed
// reports, not real captures, so the human false-alarm rate only says the constructed
// corpus still passes; it is not a measured false-alarm rate on people. A human-kind
// capture in the manifest joins as a human row automatically once one exists.
//
// Each report is {server, client} in the shape scoreReport reads, with the server side
// rebuilt from the fixture headers the way the Worker builds it (header signals included,
// client consistency enriched). IP intelligence and Cloudflare bot management are absent:
// the fixtures carry no IP, so those server signals score nothing here.
import { readFileSync, writeFileSync } from "node:fs";
import { enrichClientConsistency } from "../src/report-verdict.js";
import { analyzeHeaders } from "../src/server-signals.js";
import { knownGoodBrowserReports } from "../tests/e2e/fixtures/known-good-browsers.js";

const capturesDir = new URL("../tests/e2e/fixtures/captures/", import.meta.url);

// "patchright-chrome-158-headed-macos-run-1" -> "patchright-headed", so the headed and
// headless runs of one tool stay separate sources; they score very differently.
export function captureSource(id) {
  const tool = id.replace(/-(?:chrome|chromium)-\d+.*$/, "").replace(/-\d+-.*$/, "");
  return id.includes("-headed-") ? `${tool}-headed` : tool;
}

function reportFromFixture({ headers, client }) {
  const server = {
    userAgent: headers["user-agent"] || "",
    headers,
    headerSignals: analyzeHeaders(headers, headers["user-agent"] || "")
  };
  return { server, client: enrichClientConsistency(client, server) };
}

export function buildLabelledRows() {
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", capturesDir), "utf8"));
  const rows = manifest.fixtures.map((entry) => {
    const capture = JSON.parse(readFileSync(new URL(entry.file, capturesDir), "utf8"));
    return {
      label: entry.kind === "human" ? "human" : "bot",
      source: captureSource(entry.id),
      id: entry.id,
      provenance: `capture tests/e2e/fixtures/captures/${entry.file} (#105)`,
      report: reportFromFixture(capture)
    };
  });
  for (const browserReport of knownGoodBrowserReports) {
    rows.push({
      label: "human",
      source: "known-good-constructed",
      id: browserReport.name,
      provenance: "constructed report tests/e2e/fixtures/known-good-browsers.js (#43), not a real capture",
      report: reportFromFixture(browserReport)
    });
  }
  return rows;
}

if (process.argv[1] && process.argv[1].endsWith("labelled-set.mjs")) {
  const ndjson = buildLabelledRows().map((row) => JSON.stringify(row)).join("\n") + "\n";
  if (process.argv[2]) writeFileSync(process.argv[2], ndjson);
  else process.stdout.write(ndjson);
}
