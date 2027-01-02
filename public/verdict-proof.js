// When a verdict is a fact and not a likelihood. Wording only: nothing here changes a score or a class.
//
// A decisive reason (DECISIVE_REASON_IDS in src/report-verdict.js) always classifies a run as likely_bot. Some
// of them are also proof: a person using this browser does not produce them, and neither does an ordinary
// extension or an assistive tool. A run that carries one of those is stated as "This is a bot". A low score, or a
// decisive reason a person can set off, keeps "Looks like a bot".
//
// Decisive, but left out here because a person can set them off:
//   synthetic_input: keyboard-navigation extensions such as Vimium click by dispatching script events.
//   webdriver_own_property, webdriver_getter_patched: a privacy or spoofing extension can redefine the flag.
//   pointer_zero_pressure: Chromium turns a press made through the accessibility tree (a screen reader or voice
//     control) into a trusted mouse pointerdown with the default pressure, 0.

import { agentNames, classifyAgentMarkers } from "./agent-markers.js";

export const PROOF_REASON_IDS = new Set([
  "navigator_webdriver",
  "client_headless_user_agent",
  "automation_globals",
  "document_automation_keys",
  "agent_page_markers",
  "pointer_twist"
]);

// The reason that proves it, an agent's own page elements first because they also say which agent. Null when
// nothing in the report is proof.
export function proofReason(reasons) {
  const proofs = (Array.isArray(reasons) ? reasons : []).filter((reason) => PROOF_REASON_IDS.has(reason?.id));
  return proofs.find((reason) => reason.id === "agent_page_markers") || proofs[0] || null;
}

// The agent whose elements were on the page, or "" when the proof does not say which one. Read from the evidence
// through the same allow list the Worker scores with, so a pasted report cannot put its own words here.
export function provenAgent(reasons) {
  const proof = proofReason(reasons);
  const markers = proof?.id === "agent_page_markers" ? classifyAgentMarkers(proof.data) : null;
  return markers ? agentNames(markers) : "";
}
