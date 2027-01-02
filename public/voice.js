import { reasonHeadline } from "./checks-view-model.js";
import { proofReason, provenAgent } from "./verdict-proof.js";

const FIGURES = {
  inspector: { src: "https://blowhorn.ai/assets/brand/mascot/locked-6/major-6-head.webp", alt: "Major Blowhorn, a teal rooster in a drill sergeant's campaign hat, shouting into his bullhorn" },
  bot: { src: "/assets/brand/robo-recruit.webp", alt: "Robo-Recruit, a wind-up tin-can chicken, saluting" }
};

const VERDICTS = {
  pending: {
    label: "Inspecting",
    title: "Hold still, recruit.",
    line: "Inspection in progress.",
    figure: "inspector"
  },
  likely_human: {
    label: "Human",
    title: "At ease. You pass inspection.",
    line: "Nothing here reads as a bot. Boots could use a polish.",
    figure: "inspector"
  },
  suspicious: {
    label: "Suspicious",
    title: "Fall in. A few tells showed.",
    line: "Some signals disagree. Fix the first one under Top signals, then run it again.",
    figure: "inspector"
  },
  likely_bot: {
    label: "Bot",
    title: "Busted. You read as a bot.",
    line: "Every tell is listed under Top signals. Robo-Recruit sends his regards.",
    figure: "bot"
  }
};

export function verdictVoice(classification, reasons = []) {
  const voice = VERDICTS[classification] || VERDICTS.pending;
  // "Nothing here reads as a bot" is only true when the report carries no reasons.
  // When reasons exist, the card names the top signal instead of denying it.
  if (classification === "likely_human" && reasons.length) {
    const top = [...reasons].sort((a, b) => (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0))[0];
    return { ...voice, line: `Top signal: ${reasonHeadline(top.id)}`, figure: FIGURES[voice.figure] };
  }
  if (classification === "likely_bot" && proofReason(reasons)) {
    return { ...voice, title: "Busted. You are a bot.", figure: FIGURES[voice.figure] };
  }
  return { ...voice, figure: FIGURES[voice.figure] };
}

const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

// The verdict card's readout. Keys match the classification the server returns (score 75 and up is
// likely_human, 45 to 74 suspicious, under 45 likely_bot; see src/report-verdict.js), plus pending while a
// run is in flight and failed when a run ended without a verdict.
const VERDICT_WORDS = {
  pending: "In progress",
  failed: "Not scored",
  likely_human: "Looks human",
  suspicious: "Hard to tell",
  likely_bot: "Looks like a bot"
};

// Said when the report holds proof (verdict-proof.js), and never for a low score alone.
export const PROVEN_BOT_WORD = "This is a bot";

export function verdictWord(classification, reasons = []) {
  if (classification === "likely_bot" && proofReason(reasons)) {
    const agent = provenAgent(reasons);
    return agent ? `${PROVEN_BOT_WORD} (${agent})` : PROVEN_BOT_WORD;
  }
  return VERDICT_WORDS[classification] || VERDICT_WORDS.pending;
}

export function failureVoice(message) {
  return {
    ...VERDICTS.pending,
    label: "Failed",
    title: "Inspection failed.",
    line: `${message} Run the inspection again.`,
    figure: FIGURES.inspector
  };
}
