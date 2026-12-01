// Plain-language lines for extension discovery. Display only: nothing here changes the score.
// A miss is inconclusive, not proof that an extension is absent.

const CATEGORY_TEXT = [
  ["password_manager", "A password manager is present, which is typical of real users."],
  ["writing_assistant", "A writing assistant is present, which is typical of real users and is not a bot signal."],
  ["translator", "A translator extension is present, which is common for real users and is not a bot signal."],
  ["developer", "A developer extension is present. That is informational and is not scored."],
  ["wallet", "A wallet extension is present. That is informational and is not scored."],
  ["appearance", "An appearance extension is present. That is informational and is not scored."]
];

const INSIGHT_ORDER = [
  "count",
  "password_manager",
  "writing_assistant",
  "translator",
  "content_blocker",
  "developer",
  "wallet",
  "appearance",
  "no_named_detections",
  "safari_unsupported",
  "firefox_unsupported",
  "id_free_pass",
  "partial_probe"
];

export function extensionMethodLabel(method) {
  if (method === "both") return "ID probes and side effects";
  if (method === "id_probe") return "ID probes";
  if (method === "id_free") return "Side effects only";
  if (method === "none") return "No extension probes";
  return "Extension probe";
}

export function buildExtensionInsights(extensions) {
  const source = extensions && typeof extensions === "object" && !Array.isArray(extensions) ? extensions : {};
  const lines = new Map();
  const found = namedFound(source);
  const checked = resourcesChecked(source);
  const skipped = wholeNumber(source.budgetSkipped);
  lines.set("count", {
    id: "count",
    text: countSentence(found, checked, skipped)
  });

  const categories = presentCategories(source);
  for (const [id, text] of CATEGORY_TEXT) {
    if (categories.has(id)) lines.set(id, { id, text });
  }
  if (source.idFree?.contentBlocker?.active === true) {
    lines.set("content_blocker", {
      id: "content_blocker",
      text: "A content blocker is hiding bait elements."
    });
  } else if (categories.has("content_blocker")) {
    lines.set("content_blocker", {
      id: "content_blocker",
      text: "A content blocker is present, which is common for real users."
    });
  }

  if (idProbesRan(source) && found === 0 && checked > 0) {
    lines.set("no_named_detections", {
      id: "no_named_detections",
      text: "No named extensions were detected. That is common in automation profiles and in a fresh or privacy-hardened browser, and it is not proof of automation."
    });
  }
  if (source.browserFamily === "safari" && source.idProbing === "unsupported") {
    lines.set("safari_unsupported", {
      id: "safari_unsupported",
      text: "Safari cannot be ID-probed. This browser uses per-launch or per-install UUIDs on safari-web-extension URLs, so only visible side effects can be checked."
    });
  }
  if (source.browserFamily === "firefox" && source.idProbing === "unsupported") {
    lines.set("firefox_unsupported", {
      id: "firefox_unsupported",
      text: "Firefox cannot be ID-probed. This browser uses per-profile UUIDs on moz-extension URLs, so only visible side effects can be checked."
    });
  }
  if (source.method === "id_free" || source.method === "both") {
    lines.set("id_free_pass", {
      id: "id_free_pass",
      text: "The id-free pass looked for extension-scheme URLs and a content-blocker bait."
    });
  }
  lines.set("partial_probe", {
    id: "partial_probe",
    text: "This is a partial probe of a short public list, not a complete inventory. Misses are inconclusive: an extension may be disabled, use use_dynamic_url, have a drifted path, be blocked by a content security policy, or have timed out."
  });

  return INSIGHT_ORDER.filter((id) => lines.has(id)).map((id) => lines.get(id));
}

function countSentence(found, checked, skipped) {
  const named = found === 1 ? "1 named extension" : `${found} named extensions`;
  const resources = checked === 1 ? "1 resource" : `${checked} resources`;
  let text = `This run found ${named} from a short public list of well-known products, after checking ${resources}.`;
  if (skipped > 0) {
    text += " Some probes did not start because the time budget ran out, and those are inconclusive.";
  }
  return text;
}

function presentCategories(extensions) {
  const found = new Set();
  for (const row of Array.isArray(extensions.results) ? extensions.results : []) {
    if (row?.detected && row.category) found.add(row.category);
  }
  for (const row of Array.isArray(extensions.detected) ? extensions.detected : []) {
    if (row?.category) found.add(row.category);
  }
  return found;
}

function namedFound(extensions) {
  const fromResults = Array.isArray(extensions.results)
    ? extensions.results.filter((row) => row?.detected).length
    : 0;
  const fromDetected = Array.isArray(extensions.detected) ? extensions.detected.length : 0;
  if (Number.isInteger(extensions.detectedCount) && extensions.detectedCount >= 0) {
    return Math.max(extensions.detectedCount, fromResults, fromDetected);
  }
  return Math.max(fromResults, fromDetected);
}

function resourcesChecked(extensions) {
  if (Number.isInteger(extensions.checked) && extensions.checked >= 0) return extensions.checked;
  return Array.isArray(extensions.results) ? extensions.results.length : 0;
}

function idProbesRan(extensions) {
  if (extensions.method === "id_probe" || extensions.method === "both") return true;
  if (extensions.method === "id_free" || extensions.method === "none") return false;
  return extensions.idProbing === "ran";
}

function wholeNumber(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}
