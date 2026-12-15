// Scores a labelled set of reports and shows how the verdict and each score threshold perform.
//
// Usage: node scripts/calibrate.mjs labelled.ndjson [--json]
//        node scripts/calibrate.mjs labelled.ndjson --interaction [--json]
//        node scripts/labelled-set.mjs | node scripts/calibrate.mjs -   (the repo set, #117)
//
// Each line of the input is {"label": "human" | "bot", "report": <the report object scoreReport reads>}
// with an optional "source" (for example "browser-use", "stock-chrome") used for the per-source table.
// Labels come from ground-truth captures (#105, #74 to #82), stock and privacy browsers (#43) and
// completed interaction runs. The script reads files only and writes nothing.
//
// --interaction fits interaction thresholds from the completed human runs in the file (#124):
// a candidate per threshold (a percentile of the human metric, see THRESHOLD_FITS), adopted
// only when at least INTERACTION_CALIBRATION.minimumCompletedHumanRuns completed human runs
// carry the metric, the fit is stable across a time-ordered split half, and the value stays
// inside plausibility bounds and within fourfold of the current threshold. Below the minimum
// (or on any guard failure) the adopted set is the current INTERACTION_THRESHOLDS, unchanged,
// and the result says so instead of emitting a small-sample fit. The output records n and the
// window the runs came from, plus verdict counts before (current rules) and after (adopted
// thresholds scored with the calibrated rule set), so a flag flip can cite both. Focus and
// visibility thresholds are warn-only zero counts with no spread to fit; they are not derived.
import { readFileSync } from "node:fs";
import { evaluateInteractionChecks, INTERACTION_CALIBRATION, INTERACTION_THRESHOLDS } from "../public/interaction-checks.js";
import { INTERACTION_RULES_CALIBRATED, scoreReport } from "../src/report-verdict.js";

export function wilson(successes, total, z = 1.96) {
  if (total === 0) return { low: 0, high: 1 };
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const centre = (p + (z * z) / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denom;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

export function evaluate(rows) {
  const scored = rows.map((row) => ({ ...row, verdict: scoreReport(row.report) }));
  const bots = scored.filter((row) => row.label === "bot");
  const humans = scored.filter((row) => row.label === "human");
  const flagged = (row) => row.verdict.classification !== "likely_human";
  const caught = bots.filter(flagged).length;
  const falseAlarms = humans.filter(flagged).length;
  const sweep = [];
  for (let threshold = 10; threshold <= 100; threshold += 5) {
    const botHits = bots.filter((row) => row.verdict.score < threshold).length;
    const humanHits = humans.filter((row) => row.verdict.score < threshold).length;
    sweep.push({
      threshold,
      recall: bots.length ? botHits / bots.length : null,
      false_alarm_rate: humans.length ? humanHits / humans.length : null
    });
  }
  const bySource = {};
  for (const row of scored) {
    const key = `${row.source || "unlabelled"} (${row.label})`;
    bySource[key] ||= { runs: 0, flagged: 0 };
    bySource[key].runs += 1;
    if (flagged(row)) bySource[key].flagged += 1;
  }
  return {
    bots: bots.length,
    humans: humans.length,
    bot_recall: bots.length ? caught / bots.length : null,
    bot_recall_ci: wilson(caught, bots.length),
    human_false_alarm_rate: humans.length ? falseAlarms / humans.length : null,
    human_false_alarm_ci: wilson(falseAlarms, humans.length),
    sweep,
    by_source: bySource
  };
}

export function parseNdjson(text) {
  return text.split("\n").filter((line) => line.trim()).map((line, i) => {
    const row = JSON.parse(line);
    if (row.label !== "human" && row.label !== "bot") throw new Error(`Line ${i + 1}: label must be "human" or "bot".`);
    if (!row.report || typeof row.report !== "object") throw new Error(`Line ${i + 1}: missing report.`);
    return row;
  });
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = p * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

const round1 = (value) => Math.round(value * 10) / 10;
const round2 = (value) => Math.round(value * 100) / 100;
const finiteValues = (values) => values.filter((value) => Number.isFinite(value));

// The per-run aggregates the threshold fits read, or null for a metric a run cannot supply
// (a keyboard-only run has no centre distance, for example). Mirrors the aggregations in
// public/interaction-checks.js: farthest trusted pointer click, weakest mouse premove,
// shortest and longest trusted press, key rhythm, median dwell and total task time.
export function interactionMetrics(interaction) {
  const clicks = interaction?.click?.clicks || [];
  const isPointer = (click) => click.activation === "pointer";
  const trusted = clicks.filter((click) => click.isTrusted && isPointer(click));
  const centre = trusted.filter((click) => click.offsetFromCentre).map((click) => Math.hypot(click.offsetFromCentre.dx, click.offsetFromCentre.dy));
  const mouse = clicks.filter((click) => isPointer(click) && click.pointerType === "mouse");
  const presses = trusted.map((click) => click.pressMs).filter((value) => Number.isFinite(value));
  const rhythm = interaction?.typing?.intervalMs;
  const dwell = interaction?.typing?.dwellMs;
  return {
    centreFarPx: centre.length ? Math.max(...centre) : null,
    premoveMinSamples: mouse.length ? Math.min(...mouse.map((click) => click.premoveSamples || 0)) : null,
    premoveMinPathPx: mouse.length ? Math.min(...mouse.map((click) => click.premovePathPx || 0)) : null,
    pressMinMs: presses.length ? Math.min(...presses) : null,
    pressMaxMs: presses.length ? Math.max(...presses) : null,
    rhythmCv: rhythm && rhythm.n >= 8 && Number.isFinite(rhythm.cv) ? rhythm.cv : null,
    rhythmMeanMs: rhythm && rhythm.n >= 8 && Number.isFinite(rhythm.mean) ? rhythm.mean : null,
    dwellMedianMs: dwell && dwell.n > 0 && Number.isFinite(dwell.median) ? dwell.median : null,
    taskDurationMs: Number.isFinite(interaction?.task?.durationMs) ? interaction.task.durationMs : null
  };
}

// One fit per numeric threshold: a percentile of a human metric, rounded. p10 for a
// "at least this human" line puts about 90% of fitted human runs on the pass side by
// construction; p90 for a ceiling does the same from above. bounds are plausibility
// guardrails from the domain (a human tap is not 5 ms or 2 s), eps is the absolute
// slack in the split-half stability tolerance on top of 25% of the fitted value.
const p10 = (values) => percentile(values, 0.1);
const p90 = (values) => percentile(values, 0.9);
const THRESHOLD_FITS = [
  { id: "centrePassPx", metric: "centreFarPx", fit: (v) => round1(p10(v)), bounds: [0.5, 5], eps: 0.5 },
  { id: "centreFailPx", metric: "centreFarPx", fit: (v) => round1(p10(v) * 0.5), bounds: [0.25, 2.5], eps: 0.25 },
  { id: "premovePassSamples", metric: "premoveMinSamples", fit: (v) => Math.floor(p10(v)), bounds: [1, 10], eps: 1 },
  { id: "premovePassPathPx", metric: "premoveMinPathPx", fit: (v) => Math.floor(p10(v)), bounds: [5, 100], eps: 10 },
  { id: "pressPassMinMs", metric: "pressMinMs", fit: (v) => Math.floor(p10(v)), bounds: [10, 60], eps: 10 },
  { id: "pressPassMaxMs", metric: "pressMaxMs", fit: (v) => Math.ceil(p90(v)), bounds: [150, 600], eps: 25 },
  { id: "pressFailMs", metric: "pressMinMs", fit: (v) => Math.round(p10(v) / 3), bounds: [3, 20], eps: 3 },
  { id: "rhythmPassCv", metric: "rhythmCv", fit: (v) => round2(p10(v)), bounds: [0.08, 0.4], eps: 0.03 },
  { id: "rhythmFailCv", metric: "rhythmCv", fit: (v) => round2(p10(v) / 3), bounds: [0.02, 0.13], eps: 0.01 },
  { id: "rhythmPassMeanMs", metric: "rhythmMeanMs", fit: (v) => Math.floor(p10(v)), bounds: [40, 250], eps: 10 },
  { id: "rhythmFailMeanMs", metric: "rhythmMeanMs", fit: (v) => Math.round(p10(v) / 2), bounds: [15, 125], eps: 5 },
  { id: "dwellPassMinMs", metric: "dwellMedianMs", fit: (v) => Math.floor(p10(v)), bounds: [25, 120], eps: 10 },
  { id: "dwellPassMaxMs", metric: "dwellMedianMs", fit: (v) => Math.ceil(p90(v)), bounds: [180, 500], eps: 25 },
  { id: "taskPassMs", metric: "taskDurationMs", fit: (v) => Math.floor(p10(v)), bounds: [1000, 4000], eps: 250 },
  { id: "taskFailMs", metric: "taskDurationMs", fit: (v) => Math.round(p10(v) * 0.53), bounds: [400, 2120], eps: 125 }
];
const NOT_DERIVED = ["focusUntrustedPass", "focusWithoutGesturePass", "focusInputUnfocusedPass", "focusBlurOutOfOrderPass", "visibilityHiddenPass", "visibilityUnfocusedPass"];

function unwrapInteraction(row) {
  if (!row || typeof row !== "object") return null;
  // Labelled NDJSON rows wrap the report; bare reports and bare interaction
  // reports are accepted too, so a maintainer export needs no reshaping.
  return row.client?.interaction ?? row.interaction ?? row.report?.client?.interaction ?? row.report?.interaction ?? (row.report?.task ? row.report : null) ?? (row.task ? row : null);
}

function rowTime(row, interaction) {
  for (const candidate of [row?.received_at, row?.receivedAt, row?.collectedAt, row?.timestamp, row?.at, row?.report?.received_at, row?.report?.receivedAt, interaction?.receivedAt, interaction?.received_at]) {
    const time = Date.parse(candidate || "");
    if (Number.isFinite(time)) return time;
  }
  return null;
}

// Fits candidate interaction thresholds from completed human runs. Rows may be labelled
// NDJSON rows ({label, report}), full reports, or bare interaction reports; runs labelled
// "bot" never count toward the human fit, and uncompleted runs count toward nothing.
// The stability guard is per threshold: below the minimum run count nothing is adopted,
// and above it a threshold whose split-half fits disagree, that lands outside its
// plausibility bounds, or that moved more than fourfold from the current value keeps
// the current value. The returned window is the span of run timestamps when the rows
// carry any, else null; the caller records where the rows came from in `source`.
export function deriveInteractionThresholds(rows, options = {}) {
  const current = options.current ?? INTERACTION_THRESHOLDS;
  const minRuns = options.minimumCompletedHumanRuns ?? INTERACTION_CALIBRATION.minimumCompletedHumanRuns;
  const entries = [];
  for (const row of rows || []) {
    const interaction = unwrapInteraction(row);
    if (!interaction || interaction.task?.completed !== true) continue;
    if (row?.label === "bot") continue;
    entries.push({ time: rowTime(row, interaction), metrics: interactionMetrics(interaction) });
  }
  const ordered = [...entries].sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
  const times = entries.map((entry) => entry.time).filter((time) => time !== null);
  const window = times.length ? { from: new Date(Math.min(...times)).toISOString().slice(0, 10), to: new Date(Math.max(...times)).toISOString().slice(0, 10) } : null;
  const half = Math.ceil(ordered.length / 2);
  const halves = [ordered.slice(0, half), ordered.slice(half)];

  const candidate = {};
  const guards = {};
  const adopted = { ...current };
  for (const spec of THRESHOLD_FITS) {
    const valuesOf = (list) => finiteValues(list.map((entry) => entry.metrics[spec.metric]));
    const full = valuesOf(ordered);
    const fitted = full.length ? spec.fit(full) : null;
    candidate[spec.id] = fitted;
    const halfFits = halves.map((list) => {
      const values = valuesOf(list);
      return values.length >= 5 ? spec.fit(values) : null;
    });
    let reason = "adopted";
    if (entries.length < minRuns) reason = "below_minimum_runs";
    else if (full.length < minRuns) reason = "too_few_metric_values";
    else if (halfFits.some((value) => value === null) || Math.abs(halfFits[0] - halfFits[1]) > 0.25 * Math.abs(fitted) + spec.eps) reason = "unstable_split_half";
    else if (fitted < spec.bounds[0] || fitted > spec.bounds[1]) reason = "outside_plausibility_bounds";
    else if (current[spec.id] > 0 && (fitted / current[spec.id] < 0.25 || fitted / current[spec.id] > 4)) reason = "moved_too_far_from_current";
    if (reason === "adopted") adopted[spec.id] = fitted;
    guards[spec.id] = { adopted: reason === "adopted", reason, metric_n: full.length, half_a: halfFits[0], half_b: halfFits[1] };
  }
  // Fail lines must stay below their pass lines, and the dwell band must not invert;
  // if an adopted pair crosses, the fail (or band) side reverts to the current value.
  for (const [low, high] of [["centreFailPx", "centrePassPx"], ["pressFailMs", "pressPassMinMs"], ["rhythmFailCv", "rhythmPassCv"], ["rhythmFailMeanMs", "rhythmPassMeanMs"], ["taskFailMs", "taskPassMs"]]) {
    if (!(adopted[low] < adopted[high])) {
      adopted[low] = current[low];
      guards[low] = { ...guards[low], adopted: false, reason: "crosses_pass_line" };
    }
  }
  if (!(adopted.dwellPassMinMs < adopted.dwellPassMaxMs)) {
    adopted.dwellPassMinMs = current.dwellPassMinMs;
    guards.dwellPassMinMs = { ...guards.dwellPassMinMs, adopted: false, reason: "crosses_pass_line" };
  }

  const allAdopted = THRESHOLD_FITS.every((spec) => guards[spec.id].adopted);
  return {
    n: entries.length,
    minimumCompletedHumanRuns: minRuns,
    window,
    source: options.source ?? null,
    status: entries.length < minRuns ? "blocked_below_minimum" : allAdopted ? "ready" : "guarded",
    readyToFlip: entries.length >= minRuns && allAdopted,
    current: { ...current },
    candidate,
    adopted,
    guards,
    notDerived: [...NOT_DERIVED]
  };
}

// Verdict counts before (current thresholds and rules) and after (adopted thresholds
// scored with the calibrated rule set) over the labelled full reports in rows. Runs
// without a scoreable report are skipped and counted in `skipped`.
export function verdictCountsBeforeAfter(rows, calibration) {
  const tally = () => ({ likely_human: 0, suspicious: 0, likely_bot: 0 });
  const result = {
    runs: 0,
    skipped: 0,
    before: { human: tally(), bot: tally(), all: tally() },
    after: { human: tally(), bot: tally(), all: tally() }
  };
  for (const row of rows || []) {
    const report = row?.report;
    if (!report || typeof report !== "object") {
      result.skipped += 1;
      continue;
    }
    const label = row.label === "bot" ? "bot" : "human";
    const before = scoreReport(report);
    const interaction = unwrapInteraction(report);
    let after = before;
    if (interaction?.task?.completed === true) {
      const candidateInteraction = { ...interaction, checks: evaluateInteractionChecks(interaction, calibration.adopted) };
      after = scoreReport(report, candidateInteraction, undefined, undefined, INTERACTION_RULES_CALIBRATED);
    }
    result.runs += 1;
    for (const bucket of [label, "all"]) {
      result.before[bucket][before.classification] += 1;
      result.after[bucket][after.classification] += 1;
    }
  }
  return result;
}

const pct = (value) => (value == null ? "n/a" : `${(value * 100).toFixed(1)}%`);

if (process.argv[1] && process.argv[1].endsWith("calibrate.mjs")) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/calibrate.mjs labelled.ndjson [--interaction] [--json]");
    process.exit(2);
  }
  const rows = parseNdjson(readFileSync(file === "-" ? 0 : file, "utf8"));
  if (process.argv.includes("--interaction")) {
    const calibration = deriveInteractionThresholds(rows, { source: file });
    const verdictCounts = verdictCountsBeforeAfter(rows, calibration);
    const result = { calibration, verdict_counts: verdictCounts };
    if (process.argv.includes("--json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`completed human runs ${calibration.n} (minimum ${calibration.minimumCompletedHumanRuns}), window ${calibration.window ? `${calibration.window.from} to ${calibration.window.to}` : "undated"}`);
      console.log(`status ${calibration.status}, ready to flip ${calibration.readyToFlip}`);
      console.log("\nid          current  candidate  adopted  guard");
      for (const spec of THRESHOLD_FITS) {
        const guard = calibration.guards[spec.id];
        console.log(`${spec.id.padEnd(20)}  ${String(calibration.current[spec.id]).padStart(7)}  ${String(calibration.candidate[spec.id]).padStart(9)}  ${String(calibration.adopted[spec.id]).padStart(7)}  ${guard.reason}`);
      }
      console.log("\nverdicts            human              bot                all");
      for (const when of ["before", "after"]) {
        const counts = verdictCounts[when];
        const cell = (bucket) => `H${counts[bucket].likely_human}/S${counts[bucket].suspicious}/B${counts[bucket].likely_bot}`;
        console.log(`${when.padEnd(20)}  ${cell("human").padEnd(18)}  ${cell("bot").padEnd(18)}  ${cell("all")}`);
      }
    }
    process.exit(0);
  }
  const result = evaluate(rows);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`bots ${result.bots}, humans ${result.humans}`);
    console.log(`bot recall ${pct(result.bot_recall)} (95% ${pct(result.bot_recall_ci.low)} to ${pct(result.bot_recall_ci.high)})`);
    console.log(`human false alarms ${pct(result.human_false_alarm_rate)} (95% ${pct(result.human_false_alarm_ci.low)} to ${pct(result.human_false_alarm_ci.high)})`);
    console.log("\nthreshold  recall  false alarms");
    for (const row of result.sweep) console.log(`${String(row.threshold).padStart(9)}  ${pct(row.recall).padStart(6)}  ${pct(row.false_alarm_rate).padStart(12)}`);
    console.log("\nsource                          runs  flagged");
    for (const [key, v] of Object.entries(result.by_source)) console.log(`${key.padEnd(30)}  ${String(v.runs).padStart(4)}  ${String(v.flagged).padStart(7)}`);
  }
}
