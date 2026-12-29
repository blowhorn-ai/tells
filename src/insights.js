import { CARD_ART } from "./card-art.js";
import { INFO_REASONS } from "./report-catalog.js";
import { EXT_PRODUCT_DIM, EXT_RUN_DIM, PRODUCTS } from "./extension-counts.js";
// The insights report (blowhorn-ai/tells#107): cards computed from the daily aggregates in agg_counts.
// Everything here reads aggregate counts only. No card holds anything from one visitor.

export const SAMPLE_LABEL = "This is a sample of visitors, not the whole web.";
export const WINDOWS = [7, 30, 90];
// Share-card paths (/insights/card/<id>.svg) and the cache keys a refresh purges. One list, so a new card is both.
export const CARD_IDS = Object.keys(CARD_ART);
const FLAGGED = (cls) => cls !== "likely_human";

// A product is listed only from this many runs in the window. Runs are not people: one visitor can make five.
export const EXTENSION_MIN_RUNS = 5;
export const EXTENSION_NOTE = "Detection is partial: id probes run on Chromium browsers only, and a miss is not proof that an extension is absent. Shares are of runs that reported extension checks, from a sample of visitors.";

const pct = (n, d) => (d > 0 ? Math.round((1000 * n) / d) / 10 : 0);
const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

export function windowStart(now, days) {
  const start = new Date(now.getTime() - (days - 1) * 86400000);
  return start.toISOString().slice(0, 10);
}

// Report poisoning limit (#123): insights aggregate unauthenticated submissions, so one
// flooding day must not move a card. Without a per-source key (a deliberate decision, see
// THREAT_MODEL.md) the only honest handle is volume: a day may count at most BURST_MULTIPLE
// times a typical day, and a typical small day is never capped below DAY_FLOOR runs. An
// over-cap day is scaled down across every dimension at once, and the payload names it in
// capped_days so the page can say what happened.
export const DAY_FLOOR = 25;
export const BURST_MULTIPLE = 3;

export function capBurstDays(rows) {
  const totals = new Map();
  for (const row of rows) {
    if (row.dim === "total" && row.k === "all") {
      totals.set(row.day, (totals.get(row.day) || 0) + Number(row.n || 0));
    }
  }
  if (totals.size === 0) return { rows, capped: [] };
  const ordered = [...totals.values()].sort((a, b) => a - b);
  const typical = ordered[Math.floor((ordered.length - 1) / 2)];
  const cap = Math.max(DAY_FLOOR, BURST_MULTIPLE * typical);
  const factor = new Map();
  const capped = [];
  for (const [day, total] of totals) {
    if (total > cap) {
      factor.set(day, cap / total);
      capped.push({ day, observed: total, kept: cap });
    }
  }
  if (!capped.length) return { rows, capped };
  return { rows: scaleDays(rows, factor), capped };
}

// Where the class sits in the keys of the dimensions that split each class (see aggregateRow).
const CLASS_PART = { browser: 2, asn: 1, interaction: 0 };

// Rounding each row on its own lets split rows drift from their totals. So each set of rows that adds up to one
// figure is scaled together: the parts are rounded down, then the units left over go to the largest remainders.
function scaleDays(rows, factor) {
  const groups = new Map();
  const classes = new Map();
  rows.forEach((row, index) => {
    if (!factor.has(row.day)) return;
    let group = row.k;
    if (["class", "risk", "score", "country"].includes(row.dim)) group = "";
    else if (row.dim in CLASS_PART) group = row.k.split("|")[CLASS_PART[row.dim]];
    else if (row.dim === "check") group = row.k.split("|")[0];
    const id = `${row.day}\u0000${row.dim}\u0000${group}`;
    if (!groups.has(id)) groups.set(id, { day: row.day, dim: row.dim, group, members: [] });
    groups.get(id).members.push({ index, k: row.k, n: Number(row.n || 0) });
  });

  const out = [...rows];
  // "class" goes first: the dimensions that split a class add up to what that class kept.
  const ordered = [...groups.values()].sort((a, b) => Number(b.dim === "class") - Number(a.dim === "class"));
  for (const { day, dim, group, members } of ordered) {
    const scale = factor.get(day);
    const kept = dim in CLASS_PART ? classes.get(`${day}\u0000${group}`) : undefined;
    const target = kept ?? Math.round(members.reduce((sum, m) => sum + m.n, 0) * scale);
    const parts = members.map((m) => ({ ...m, whole: Math.floor(m.n * scale), rest: (m.n * scale) % 1 }));
    let left = target - parts.reduce((sum, p) => sum + p.whole, 0);
    parts.sort((a, b) => b.rest - a.rest || a.k.localeCompare(b.k));
    for (const part of parts) {
      const n = part.whole + (left > 0 ? 1 : 0);
      left -= 1;
      out[part.index] = { ...rows[part.index], n };
      if (dim === "class") classes.set(`${day}\u0000${part.k}`, n);
    }
  }
  return out;
}

function tally(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = `${row.dim}\u0000${row.k}`;
    map.set(key, (map.get(key) || 0) + Number(row.n || 0));
  }
  const dim = (name) => [...map.entries()]
    .filter(([key]) => key.startsWith(`${name}\u0000`))
    .map(([key, n]) => ({ k: key.slice(name.length + 1), n }));
  return { dim, total: map.get("total\u0000all") || 0 };
}

// The Monday that starts the UTC week a day falls in.
export function weekStart(day) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

// Products ranked by the share of runs with extension checks that found them, and the same shares by week. Only
// catalog products are read, and only those with EXTENSION_MIN_RUNS runs in the window. A product that any week found
// in fewer runs than that is left out of every week: with only that week hidden, the window total minus the shown
// weeks would give its count.
function extensionData(rows) {
  const runs = new Map();
  const found = new Map();
  const weeks = new Map();
  let since = null;
  const week = (day) => {
    const key = weekStart(day);
    if (!weeks.has(key)) weeks.set(key, { week: key, runs: 0, found: new Map() });
    return weeks.get(key);
  };
  for (const row of rows) {
    const n = Number(row.n || 0);
    if (row.dim === EXT_RUN_DIM && row.k === "all") {
      runs.set("all", (runs.get("all") || 0) + n);
      week(row.day).runs += n;
      if (n > 0 && (!since || row.day < since)) since = row.day;
    } else if (row.dim === EXT_PRODUCT_DIM && PRODUCTS.has(row.k)) {
      found.set(row.k, (found.get(row.k) || 0) + n);
      const w = week(row.day);
      w.found.set(row.k, (w.found.get(row.k) || 0) + n);
    }
  }
  const withChecks = runs.get("all") || 0;
  const products = [...found.entries()]
    .filter(([, n]) => n >= EXTENSION_MIN_RUNS && withChecks > 0)
    .map(([id, n]) => ({ id, name: PRODUCTS.get(id).name, category: PRODUCTS.get(id).category, runs: n, share: pct(Math.min(n, withChecks), withChecks) }))
    .sort((a, b) => b.runs - a.runs || a.id.localeCompare(b.id));
  const tooFew = (id) => [...weeks.values()].some((w) => w.found.get(id) > 0 && w.found.get(id) < EXTENSION_MIN_RUNS);
  const shownByWeek = new Set(products.map((p) => p.id).filter((id) => !tooFew(id)));
  const byWeek = [...weeks.values()].filter((w) => w.runs > 0).sort((a, b) => a.week.localeCompare(b.week))
    .map((w) => ({
      week: w.week,
      runs: w.runs,
      products: [...w.found.entries()].filter(([id, n]) => shownByWeek.has(id) && n > 0).map(([id, n]) => ({ id, runs: n, share: pct(Math.min(n, w.runs), w.runs) }))
        .sort((a, b) => b.runs - a.runs || a.id.localeCompare(b.id))
    }));
  return { runsWithChecks: withChecks, since, products, weeks: byWeek };
}

function top(list, count) {
  return [...list].sort((a, b) => b.n - a.n || a.k.localeCompare(b.k)).slice(0, count);
}

export function buildInsights(rows, windowDays, now = new Date()) {
  const { rows: counted, capped } = capBurstDays(rows);
  const { dim, total } = tally(counted);
  const asOf = now.toISOString().slice(0, 10);
  const label = { sample: total, window_days: windowDays, as_of: asOf, note: SAMPLE_LABEL };
  if (capped.length) label.capped_days = capped;
  const card = (id, title, headline, data, extra = {}) => ({
    id,
    title,
    headline,
    quote: `${headline} (n = ${(extra.sample ?? total).toLocaleString("en-US")} runs, last ${windowDays} days, as of ${asOf}). ${SAMPLE_LABEL} Blowhorn Tells`,
    ...label,
    data,
    ...extra
  });

  // The extensions report (/insights/extensions/) reads this even when no product has enough runs for a card, so it
  // can say how many runs have been counted rather than nothing.
  const ext = extensionData(counted);
  const extensions = {
    runs_with_checks: ext.runsWithChecks,
    since: ext.since,
    products: ext.products,
    weeks: ext.weeks,
    min_runs: EXTENSION_MIN_RUNS,
    note: EXTENSION_NOTE
  };

  if (total === 0) {
    return { ...label, empty: true, cards: [], extensions };
  }

  const cards = [];

  // Days aggregated before a reason became info still count it, so the cards filter here too.
  const tell = (id) => !INFO_REASONS.has(id);
  const reasons = top(dim("reason").filter((r) => tell(r.k)), 12).map((r) => ({ id: r.k, runs: r.n, share: pct(r.n, total) }));
  if (reasons.length) {
    cards.push(card("reasons", "What gives a bot away", `The most common tell, ${reasons[0].id}, fired in ${reasons[0].share}% of runs`, { reasons }));
  }

  const classes = dim("class").map((c) => ({ class: c.k, runs: c.n, share: pct(c.n, total) }))
    .sort((a, b) => b.runs - a.runs);
  const histogram = Array.from({ length: 10 }, (_, i) => ({ bucket: i, runs: dim("score").find((s) => s.k === String(i))?.n || 0 }));
  const human = classes.find((c) => c.class === "likely_human")?.share || 0;
  cards.push(card("verdicts", "How runs score", `${human}% of runs scored as likely human`, { classes, histogram }));

  const pairs = top(dim("pair").filter((p) => p.k.split("|").every(tell)), 10).map((p) => {
    const [a, b] = p.k.split("|");
    return { a, b, runs: p.n, share: pct(p.n, total) };
  });
  if (pairs.length) {
    cards.push(card("pairs", "Tells that travel together", `${pairs[0].a} and ${pairs[0].b} fired together in ${pairs[0].share}% of runs`, { pairs }));
  }

  const asn = new Map();
  for (const entry of dim("asn")) {
    const [kind, cls] = entry.k.split("|");
    const row = asn.get(cls) || { class: cls, runs: 0, datacenter: 0 };
    row.runs += entry.n;
    if (kind === "datacenter") row.datacenter += entry.n;
    asn.set(cls, row);
  }
  const datacenter = [...asn.values()].map((r) => ({ ...r, share: pct(r.datacenter, r.runs) })).sort((a, b) => b.runs - a.runs);
  const dcRuns = datacenter.reduce((sum, r) => sum + r.datacenter, 0);
  cards.push(card("datacenter", "Datacenter addresses", `${pct(dcRuns, total)}% of runs came from datacenter addresses`, { datacenter }));

  const inter = { completed: 0, flagged: 0 };
  for (const entry of dim("interaction")) {
    const [cls, done] = entry.k.split("|");
    if (done === "1") {
      inter.completed += entry.n;
      if (FLAGGED(cls)) inter.flagged += entry.n;
    }
  }
  if (inter.completed > 0) {
    cards.push(card("falsealarm", "The false alarm rate", `${pct(inter.flagged, inter.completed)}% of runs that completed the human interaction challenge were still flagged`, { ...inter, share: pct(inter.flagged, inter.completed) }, { sample: inter.completed }));
  }

  const cohorts = new Map();
  for (const entry of dim("browser")) {
    const [ua, os, cls] = entry.k.split("|");
    const key = `${ua} on ${os}`;
    const row = cohorts.get(key) || { cohort: key, runs: 0, flagged: 0 };
    row.runs += entry.n;
    if (FLAGGED(cls)) row.flagged += entry.n;
    cohorts.set(key, row);
  }
  const allFlagged = [...cohorts.values()].reduce((s, r) => s + r.flagged, 0);
  const rate = allFlagged / total;
  const browsers = [...cohorts.values()].sort((a, b) => b.runs - a.runs).slice(0, 12)
    .map((r) => ({ ...r, share: pct(r.flagged, r.runs) }));
  if (browsers.length) {
    cards.push(card("browsers", "Browsers and how they score", `${browsers[0].cohort} is the largest group, ${browsers[0].share}% flagged`, { browsers, overall_flagged_share: pct(allFlagged, total) }));
  }

  const checks = new Map();
  for (const entry of dim("check")) {
    const [name, status] = entry.k.split("|");
    const row = checks.get(name) || { name, statuses: {}, runs: 0 };
    row.statuses[status] = (row.statuses[status] || 0) + entry.n;
    row.runs += entry.n;
    checks.set(name, row);
  }
  const checkList = top([...checks.values()].map((r) => ({ k: r.name, n: r.runs, ...r })), 12);
  if (checkList.length) {
    cards.push(card("checks", "Check health", `${plural(checks.size, "check")} reported in this window`, { checks: checkList.map(({ name, statuses, runs }) => ({ name, statuses, runs })) }));
  }

  const countries = top(dim("country"), 20).map((c) => ({ country: c.k, runs: c.n, share: pct(c.n, total) }));
  if (countries.length) {
    cards.push(card("countries", "Where runs come from", `${countries[0].country} is the largest source, ${countries[0].share}% of runs`, { countries }));
  }

  // No fixed list can name what the data will show. Rank each browser group by how far its flagged count sits
  // from what the overall rate predicts. A larger sample moves the count further, so big groups rank first
  // without any cut-off.
  const standouts = [...cohorts.values()]
    .map((r) => ({ ...r, expected: Math.round(r.runs * rate * 10) / 10, excess: Math.round((r.flagged - r.runs * rate) * 10) / 10, share: pct(r.flagged, r.runs) }))
    .filter((r) => r.excess !== 0)
    .sort((a, b) => Math.abs(b.excess) - Math.abs(a.excess))
    .slice(0, 6);
  if (standouts.length) {
    const s = standouts[0];
    cards.push(card("standouts", "Standouts", `${s.cohort} is flagged ${s.excess > 0 ? "more" : "less"} than the overall rate: ${s.share}% against ${pct(allFlagged, total)}% (${plural(s.runs, "run")})`, { standouts }));
  }

  if (ext.products.length) {
    const lead = ext.products[0];
    cards.push(card("extensions", "Extensions found", `${lead.name} was found in ${lead.share}% of runs with extension checks`,
      { products: ext.products, weeks: ext.weeks, min_runs: EXTENSION_MIN_RUNS, note: EXTENSION_NOTE },
      { sample: ext.runsWithChecks }));
  }

  return { ...label, empty: false, cards, extensions };
}

const MAX_LINES = 5;

export function shareCardSvg(card) {
  const esc = (text) => String(text).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);
  const words = String(card.headline).split(" ");
  const lines = [];
  let line = "";
  for (const word of words) {
    if ((line + " " + word).trim().length > 24) {
      lines.push(line);
      line = word;
    } else {
      line = (line + " " + word).trim();
    }
  }
  if (line) lines.push(line);
  if (lines.length > MAX_LINES) {
    // Cut at a word boundary and say so, never mid-sentence without a mark.
    const kept = lines.slice(0, MAX_LINES);
    kept[MAX_LINES - 1] = `${kept[MAX_LINES - 1].replace(/[\s.,;:]+$/, "").slice(0, 21)}...`;
    lines.length = 0;
    lines.push(...kept);
  }
  const body = lines.map((text, i) => `<text x="72" y="${250 + i * 70}" font-size="52" font-weight="700" fill="#FFFFFF">${esc(text)}</text>`).join("");
  const src = CARD_ART[card.id];
  const art = src ? `<image href="${src}" x="830" y="190" width="340" height="191" preserveAspectRatio="xMidYMid meet"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" style="background:#1E2117" role="img" aria-label="${esc(card.headline)}">
<rect width="1200" height="630" fill="#1E2117"/>
<rect x="0" y="0" width="16" height="630" fill="#00B39F"/>
<text x="72" y="110" font-size="30" font-weight="700" fill="#00D3A9" font-family="Helvetica, Arial, sans-serif">${esc(card.title.toUpperCase())}</text>
<g font-family="Helvetica, Arial, sans-serif">${body}</g>${art}
<text x="72" y="560" font-size="24" fill="#D9DFDC" font-family="Helvetica, Arial, sans-serif">n = ${esc(card.sample.toLocaleString("en-US"))} runs, last ${esc(card.window_days)} days, as of ${esc(card.as_of)}</text>
<text x="72" y="596" font-size="22" fill="#A3AEB2" font-family="Helvetica, Arial, sans-serif">${esc(SAMPLE_LABEL)}  Blowhorn Tells</text>
</svg>`;
}
