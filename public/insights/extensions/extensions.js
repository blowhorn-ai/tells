import { EXTENSION_MARKER_CATALOG } from "/generated/extension-markers.js";
import { EXTENSION_PROBE_CATALOG } from "/generated/extension-probes.js";
import { escapeHtml } from "/utils.js";

const $ = (selector) => document.querySelector(selector);
const NOTE = "This is a sample of visitors, not the whole web.";
const WINDOWS = [7, 30, 90];
const params = new URLSearchParams(location.search);
let windowDays = WINDOWS.includes(Number(params.get("window"))) ? Number(params.get("window")) : 30;
let latestLoad = 0;
const quotes = {};

const fmt = (n) => Number(n).toLocaleString("en-US");
const count = (n, word) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;

// One row per product, from the same two catalogs the test runs, so this list cannot drift from what is checked.
function catalog() {
  const products = new Map();
  const add = (entry, how) => {
    const row = products.get(entry.product_id) || { name: entry.display_name, category: entry.category, how: new Set() };
    row.how.add(how);
    products.set(entry.product_id, row);
  };
  for (const probe of EXTENSION_PROBE_CATALOG.probes) add(probe, "File");
  for (const marker of EXTENSION_MARKER_CATALOG.markers) add(marker, "Page mark");
  return [...products.values()].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

function renderCatalog() {
  const rows = catalog();
  $("#catalog").innerHTML = rows.map((row) =>
    `<tr><th scope="row">${escapeHtml(row.name)}<span class="kind">${escapeHtml(row.category.replaceAll("_", " "))}</span></th><td>${[...row.how].join(", ")}</td></tr>`).join("");
  $("#t-named").textContent = `Tells can name ${count(rows.length, "extension")} from a public list`;
  quotes.named = `Blowhorn Tells checks a browser for ${rows.length} named extensions from a public list. A miss is not proof that an extension is absent.`;
}

function rankedTable(products) {
  return `<table class="bars"><thead><tr><th scope="col">Extension</th><th scope="col" class="bar-cell"><span class="sr-only">Bar</span></th><th scope="col" class="num">Of runs</th><th scope="col" class="num">Runs</th></tr></thead><tbody>${products.map((p) =>
    `<tr><th scope="row">${escapeHtml(p.name)}</th><td class="bar-cell"><span class="bar" style="--w:${Math.max(0, Math.min(100, Number(p.share)))}%" aria-hidden="true"></span></td><td class="num">${Number(p.share)}%</td><td class="num dim">${fmt(p.runs)}</td></tr>`).join("")}</tbody></table>`;
}

function weekTable(weeks, names) {
  return `<table class="plain-table weeks"><thead><tr><th scope="col">Week of</th><th scope="col">Found in runs with checks</th></tr></thead><tbody>${weeks.map((w) =>
    `<tr><th scope="row">${escapeHtml(w.week)}<span class="kind">${count(w.runs, "run")}</span></th><td>${w.products.length ? w.products.map((p) => `${escapeHtml(names.get(p.id) || p.id)} ${Number(p.share)}%`).join("<br>") : "None shown"}</td></tr>`).join("")}</tbody></table>`;
}

function show(headline, body = "", claim = "", quote = "") {
  $("#t-found").textContent = headline;
  $("#foundBody").innerHTML = body;
  $("#foundClaim").textContent = claim;
  $("#foundActions").hidden = !quote;
  $("#foundActions .status").textContent = "";
  quotes.found = quote;
}

function renderFound(data) {
  if (!data) return show("The figures did not load", "<p>Reload the page to try again.</p>");
  const ext = data.extensions;
  // A report built before this page shipped has no extension block; the next rebuild adds it.
  if (!ext) return show("The figures are not ready yet", "<p>They appear after the next rebuild, within a day.</p>");
  const runs = ext.runs_with_checks;
  if (!runs) return show(`No runs with extension checks in the last ${windowDays} days`, "<p>Run the test to add one.</p>");
  const claim = `n = ${count(runs, "run")} with extension checks, last ${windowDays} days, first counted run in this window ${ext.since}, as of ${data.as_of}. ${NOTE}`;
  if (!ext.products.length) {
    return show(`Too early to rank: ${count(runs, "run")} counted`,
      `<p>An extension is listed once ${ext.min_runs} runs in this window have found it. None has yet.</p>`, claim);
  }
  const lead = ext.products[0];
  const headline = `${lead.name} was found in ${lead.share}% of runs with extension checks`;
  const names = new Map(ext.products.map((p) => [p.id, p.name]));
  show(headline, `${rankedTable(ext.products)}${weekTable(ext.weeks, names)}<p class="hint">${escapeHtml(ext.note)} An extension is listed from ${ext.min_runs} runs in the window. If any week found it in fewer runs than that, it is left out of the by-week figures.</p>`,
    claim, `${headline} (n = ${fmt(runs)} runs, last ${windowDays} days, as of ${data.as_of}). ${NOTE} Blowhorn Tells`);
}

async function load() {
  const run = ++latestLoad;
  for (const button of document.querySelectorAll("[data-window]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.window) === windowDays));
  }
  show("Loading the figures");
  let data = null;
  try {
    const response = await fetch(`/api/insights?window=${windowDays}`);
    if (response.ok) data = await response.json();
  } catch (_) {
    // A failed request leaves no result.
  }
  if (run === latestLoad) renderFound(data);
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.window) {
    windowDays = Number(button.dataset.window);
    history.replaceState(null, "", `?window=${windowDays}`);
    load();
    return;
  }
  const id = button.dataset.copy || button.dataset.share;
  if (!id) return;
  const score = "On Blowhorn Tells, being found with a password manager, translator or content blocker does not add to your score.";
  const quote = id === "score" ? score : quotes[id];
  const text = `${quote} ${location.origin}/insights/extensions/?window=${windowDays}#${id}`;
  if (button.dataset.share && navigator.share) {
    try {
      await navigator.share({ title: "Blowhorn Tells", text });
      return;
    } catch (_) {
      // Fall through to copying.
    }
  }
  const status = button.parentElement.querySelector(".status");
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = "Quote copied.";
  } catch (_) {
    status.textContent = "Copy failed. Select the text instead.";
  }
});

renderCatalog();
load();
