import { buildInteractionReport, INTERACTION_PHRASE, phraseProgress, readFieldFacts } from "./collect-interaction.js";
import { validateInteractionReport } from "./generated/validate-interaction-report.js";
import { $ } from "./dom.js";
import { discardSubmitAttempt } from "./runtime.js";

// The interaction test: Start, type the fixed phrase, Submit. The three elements carry
// data-tells-target so the capture in runtime.js and any harness can find them.
export function setupChallenge(state, renderRuntime, runChecks) {
  const startButton = $('[data-tells-target="start"]');
  const field = $('[data-tells-target="phrase"]');
  const submitButton = $('[data-tells-target="submit"]');
  const status = $("#challengeStatus");
  const nowMs = () => Math.round(performance.now() - state.startedAt);

  startButton.addEventListener("click", () => {
    if (state.interaction.startMs !== null) return;
    state.interaction.startMs = nowMs();
    field.disabled = false;
    status.textContent = `Click the field, type ${INTERACTION_PHRASE}, then press Submit or Enter.`;
    renderRuntime(state);
  });

  // Running progress so a person can tell a finished phrase from a nearly finished one
  // before pressing Submit (#124). Only the character count leaves this handler as text.
  field.addEventListener("input", () => {
    if (state.interaction.startMs === null || state.interaction.endMs !== null) return;
    const progress = phraseProgress(field.value);
    status.textContent = progress.matches
      ? `Phrase matched (${progress.length} characters). Press Submit or Enter.`
      : `${progress.length} of ${progress.phraseLength} characters.`;
  });

  // Enter in the phrase field submits, as it does in any single-line form. The keydown is
  // recorded like any other key on the field; no click is synthesised, so the click checks
  // judge the Start press and leave Submit unjudged rather than marking it script-made.
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    attemptSubmit();
  });

  submitButton.addEventListener("click", attemptSubmit);

  function attemptSubmit() {
    if (state.interaction.endMs !== null) return;
    if (state.interaction.startMs === null) {
      discardSubmitAttempt(state);
      status.textContent = "Press Start first.";
      return;
    }
    // Lost events leave a hole in the chains, so the run is not scored at all. Reloading starts a clean buffer.
    if (state.interaction.dropped > 0) {
      status.textContent = "Too many events were recorded to score this run. Reload the page and try again.";
      return;
    }
    const facts = readFieldFacts(field);
    if (!facts.valueMatches) {
      discardSubmitAttempt(state);
      const progress = phraseProgress(field.value);
      status.textContent = progress.length === progress.phraseLength
        ? `Type ${INTERACTION_PHRASE} exactly (check the spaces), then press Submit or Enter.`
        : `Type ${INTERACTION_PHRASE} exactly (${progress.phraseLength} characters; the field has ${progress.length}), then press Submit or Enter.`;
      return;
    }

    const endMs = nowMs();
    state.interaction.endMs = endMs;
    const report = buildInteractionReport(state.interaction.events, {
      ...facts,
      startMs: state.interaction.startMs,
      endMs,
      completed: true,
      fullscreen: Boolean(document.fullscreenElement)
    });
    if (!validateInteractionReport(report)) {
      state.interaction.endMs = null;
      discardSubmitAttempt(state);
      status.textContent = "The interaction test could not be scored in this browser.";
      return;
    }

    state.interaction.report = report;
    field.disabled = true;
    submitButton.disabled = true;
    renderRuntime(state);
    // Intentional: the checks run on their own after Submit, so the verdict needs no extra press.
    // runChecks writes the status line from each run's outcome.
    runChecks(state);
  }
}
