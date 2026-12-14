import { setupChallenge } from "./challenge.js";
import { setupButtons } from "./controls.js";
import { setupCollectionToggle, showCollectedTotal } from "./collection-ui.js";
import { runChecks } from "./report.js";
import {
  BEHAVIOR_CHECKPOINTS_MS,
  setupEventCapture,
  setupGeometryProbe,
  setupOverlayProbe,
  setupPerformanceProbe,
  setupRafProbe,
  setupSensorProbe
} from "./runtime.js";
import { state } from "./state.js";
import { renderRuntime, setStatus } from "./ui.js";
import { renderPerformanceMemorySurface } from "./surface-ui.js";

boot();

function boot() {
  setupEventCapture(state);
  setupRafProbe(state);
  setupPerformanceProbe(state, renderPerformanceMemorySurface);
  setupSensorProbe(state);
  setupGeometryProbe(state);
  setupOverlayProbe(state);
  setupChallenge(state, renderRuntime, runChecks);
  setupButtons(state, runChecks, setStatus);
  setupCollectionToggle();
  showCollectedTotal();
  renderRuntime(state);

  runChecks(state);
  BEHAVIOR_CHECKPOINTS_MS.forEach((delay) => {
    setTimeout(() => {
      renderRuntime(state);
    }, delay);
  });
}
