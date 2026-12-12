import { expect, test } from "@playwright/test";
import { validateInteractionReport } from "../../public/generated/validate-interaction-report.js";
import { INTERACTION_CHECK_IDS } from "../../public/interaction-checks.js";
import {
  cdpClick,
  createCdpDriver,
  createHiddenInputDriver,
  createHumanDriver,
  createKeyboardDriver,
  createPlaywrightDriver,
  createScriptFocusDriver,
  createSyntheticDriver,
  openDrill,
  TARGET
} from "./support/interaction-drivers.js";

// Tall enough that the Start, phrase and Submit controls are all on screen at once.
test.use({ viewport: { width: 1280, height: 900 } });

// Harness read path: the full /api/report body rendered in the Raw report panel.
const RAW_REPORT = '[data-tells-report="raw"]';

const SHORT = (id) => id.replace(/^int_/, "");
const CODE = { pass: "P", warn: "W", fail: "F", na: "-" };
// Each run prints its own line as it finishes, so one failing run does not hide the others.
let headerPrinted = false;

function printRow(row) {
  if (!headerPrinted) {
    headerPrinted = true;
    console.log(["", "Raw interaction statuses (P pass, W warn, F fail, - not judged)", ["run", ...INTERACTION_CHECK_IDS.map(SHORT)].join("  ")].join("\n"));
  }
  console.log([row.family, ...INTERACTION_CHECK_IDS.map((id) => CODE[row.statuses[id]] || "?")].join("  "));
  for (const click of row.interaction?.click?.clicks || []) {
    if (click.activation === "keyboard") {
      console.log(`    ${click.target}: keyboard activation, trusted ${click.isTrusted}, detail ${click.detail}`);
      continue;
    }
    console.log(`    ${click.target}: trusted ${click.isTrusted}, pointer "${click.pointerType}", detail ${click.detail}, ` +
      `press ${click.pressMs ?? "-"} ms, premove ${click.premoveSamples ?? "-"} samples ${click.premovePathPx ?? "-"} px, ` +
      `coalesced ${click.coalescedMin ?? "-"}, off centre (${click.offsetFromCentre.dx}, ${click.offsetFromCentre.dy})`);
  }
}

// The interaction report lives at /client/interaction of the raw report. It is complete when
// task.completed is true. Before Submit the panel is "No report yet." or an unfinished interaction.
async function readCompletedInteraction(page) {
  let interaction;
  await expect.poll(async () => {
    const text = await page.locator(RAW_REPORT).textContent();
    try {
      interaction = JSON.parse(text).client.interaction;
    } catch {
      interaction = null;
    }
    return interaction?.task?.completed === true;
  }).toBe(true);
  return interaction;
}

// Opens the drill, arms the completion listener, runs the driver, and reads back what the page
// and the Worker saw. The Worker's response is the one that carries the completed report.
async function runFamily(page, family, drive) {
  await openDrill(page);
  const reported = page.waitForResponse((response) => {
    if (response.request().method() !== "POST" || !response.url().endsWith("/api/report")) return false;
    return (response.request().postData() || "").includes('"completed":true');
  }, { timeout: 30_000 });

  await drive();

  const response = await reported;
  const body = await response.json();
  // Once the verdict is in, the status line says the test is done rather than still checking.
  await expect(page.locator("#challengeStatus")).toHaveText("Interaction test complete. The verdict is shown above.");
  const interaction = await readCompletedInteraction(page);
  // Harnesses read the raw report. The old page global is gone.
  expect(await page.evaluate(() => window.__tellsInteraction)).toBeUndefined();
  const statuses = Object.fromEntries((interaction?.checks || []).map((check) => [check.id, check.status]));
  const reasons = (body.verdict?.reasons || []).filter((reason) => reason.id.startsWith("int_"));
  // The Worker scores script-made input once, as synthetic_input, so int_trusted adds no reason of its own then.
  const syntheticInput = (body.verdict?.reasons || []).some((reason) => reason.id === "synthetic_input");
  const row = { family, statuses, reasons, interaction, score: body.verdict?.score, syntheticInput };
  printRow(row);
  return row;
}

const failed = (row) => INTERACTION_CHECK_IDS.filter((id) => row.statuses[id] === "fail");

function expectWorkerAgreesWithPage(row) {
  const expected = [];
  for (const id of INTERACTION_CHECK_IDS) {
    const status = row.statuses[id];
    if (id === "int_trusted" && row.syntheticInput) continue;
    if (status === "fail") expected.push([id, "medium"]);
    if (status === "warn") expected.push([id, "low"]);
  }
  const actual = row.reasons.map((reason) => [reason.id, reason.severity]);
  expect(actual.sort()).toEqual(expected.sort());
  for (const reason of row.reasons) expect(reason.severity).not.toBe("high");
}

test("human-like input is not failed by any raw check", async ({ page }) => {
  test.setTimeout(90_000);
  const row = await runFamily(page, "a human-like", () => createHumanDriver(page).run());
  expect(validateInteractionReport(row.interaction), JSON.stringify(validateInteractionReport.errors)).toBe(true);
  expect(row.interaction.task.completed).toBe(true);
  expect(row.interaction.schemaVersion).toBe(3);
  expect(failed(row)).toEqual([]);
  expect(row.statuses.int_focus).toBe("pass");
  expect(row.statuses.int_visibility).toBe("pass");
  expectWorkerAgreesWithPage(row);
});

test("programmatic focus with no click warns the focus check and does not fail it", async ({ page }) => {
  const row = await runFamily(page, "script focus", () => createScriptFocusDriver(page).run());
  expect(row.interaction.task.completed).toBe(true);
  expect(row.interaction.focus.focusWithoutGesture).toBeGreaterThan(0);
  expect(row.statuses.int_focus).toBe("warn");
  expectWorkerAgreesWithPage(row);
});

test("trusted input while the tab is hidden and unfocused warns and does not fail", async ({ page }) => {
  const row = await runFamily(page, "hidden tab", () => createHiddenInputDriver(page).run());
  expect(row.interaction.task.completed).toBe(true);
  expect(row.interaction.visibility.trustedWhileHidden).toBeGreaterThan(0);
  expect(row.interaction.visibility.trustedWithoutFocus).toBeGreaterThan(0);
  expect(row.statuses.int_visibility).toBe("warn");
  expectWorkerAgreesWithPage(row);
});

test("Playwright API clicks and fill are caught by the press, centre and key checks", async ({ page }) => {
  const row = await runFamily(page, "playwright api", () => createPlaywrightDriver(page).run());
  expect(row.interaction.task.completed).toBe(true);
  // Playwright aims at the exact centre, so every click is within 1 px: warn, or fail when within 0.5 px.
  expect(["warn", "fail"]).toContain(row.statuses.int_centre);
  // page.click() sends the press and release back to back with no hold. The gap measured is scheduling
  // alone: under 10 ms (fail) on an idle machine, 10 to 30 ms (the warn band) under load. Never a pass.
  expect(["warn", "fail"]).toContain(row.statuses.int_press);
  expect(row.statuses.int_key_chain).toBe("fail");
  expectWorkerAgreesWithPage(row);
});

test("raw CDP mouse events (no moves) and insertText are caught", async ({ page, context }) => {
  const cdp = await context.newCDPSession(page);
  const row = await runFamily(page, "raw cdp", () => createCdpDriver(page, cdp).run());
  expect(row.interaction.task.completed).toBe(true);
  // No mouseMoved is sent. Chromium may synthesize one move to the press point (1 sample, a warn) or
  // none when press and release arrive together (0 samples, a fail). Never a pass.
  expect(["warn", "fail"]).toContain(row.statuses.int_premove);
  // Press and release go out back to back (support/interaction-drivers.js), so the press is the browser's
  // handling time: under 10 ms (fail) idle, the warn band under load. Never a pass.
  expect(["warn", "fail"]).toContain(row.statuses.int_press);
  expect(row.statuses.int_key_chain).toBe("fail");
  expectWorkerAgreesWithPage(row);
});

test("a CDP press with clickCount 0 fires no click, so it starts nothing", async ({ page, context }) => {
  await openDrill(page);
  const cdp = await context.newCDPSession(page);
  await cdpClick(page, cdp, TARGET.start, 0);
  await expect(page.locator("#challengeStatus")).toHaveText("Press Start to begin.");
  const interaction = JSON.parse(await page.locator(RAW_REPORT).textContent()).client.interaction;
  expect(interaction.task.completed).toBe(false);
});

test("script-made clicks, keys and value assignment fail trust and value source", async ({ page }) => {
  const row = await runFamily(page, "synthetic", () => createSyntheticDriver(page).run());
  expect(row.interaction.task.completed).toBe(true);
  expect(row.statuses.int_trusted).toBe("fail");
  expect(row.statuses.int_value_source).toBe("fail");
  expect(row.statuses.int_click_chain).toBe("fail");
  expectWorkerAgreesWithPage(row);
});

test("keyboard-only Start and Submit are recorded as keyboard activations and not failed by the click checks", async ({ page }) => {
  const row = await runFamily(page, "keyboard only", () => createKeyboardDriver(page).run());
  expect(row.interaction.task.completed).toBe(true);
  expect(row.interaction.click.clicks.map((click) => [click.target, click.activation])).toEqual([["start", "keyboard"], ["submit", "keyboard"]]);
  expect(row.statuses.int_click_chain).toBe("pass");
  for (const id of ["int_click_detail", "int_screen_coords", "int_centre", "int_press", "int_premove", "int_coalesced"]) {
    expect(row.statuses[id], id).toBe("na");
  }
  const clickChecks = ["int_click_chain", "int_click_detail", "int_screen_coords", "int_centre", "int_press", "int_premove", "int_coalesced"];
  expect(failed(row).filter((id) => clickChecks.includes(id))).toEqual([]);
  expectWorkerAgreesWithPage(row);
});

// Enter in the phrase field completes the test (#124): no Submit click is synthesised,
// so only the Start activation is recorded and the click checks judge that alone.
test("Enter in the phrase field submits without a Submit activation", async ({ page }) => {
  const row = await runFamily(page, "enter submits", async () => {
    await page.locator(TARGET.start).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.type("tells check 42");
    await page.keyboard.press("Enter");
  });
  expect(row.interaction.task.completed).toBe(true);
  expect(row.interaction.click.clicks.map((click) => click.target)).toEqual(["start"]);
  expect(row.statuses.int_click_chain).toBe("pass");
  expectWorkerAgreesWithPage(row);
});

test("a slower inspection started before Submit does not overwrite the verdict for the completed test", async ({ page }) => {
  await openDrill(page);
  let releaseOlder;
  const olderHeld = new Promise((resolve) => { releaseOlder = resolve; });
  await page.route("**/api/report", async (route) => {
    if (!(route.request().postData() || "").includes('"completed":true')) await olderHeld;
    await route.continue();
  });
  const isReport = (completed) => (item) => item.method() === "POST" && item.url().endsWith("/api/report")
    && (item.postData() || "").includes('"completed":true') === completed;
  const olderRequest = page.waitForRequest(isReport(false));
  const olderResponse = page.waitForResponse((response) => isReport(false)(response.request()));
  const completedResponse = page.waitForResponse((response) => isReport(true)(response.request()));

  await page.locator("#runBtn").click();
  await olderRequest;
  await createKeyboardDriver(page).run();
  await completedResponse;
  const reported = async () => JSON.parse(await page.locator(RAW_REPORT).textContent()).client.interaction.task.completed;
  await expect.poll(reported).toBe(true);

  releaseOlder();
  await (await olderResponse).finished();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(await reported()).toBe(true);
  // The Interaction check row: "not taken" is a raw observed value, so it lives in the row's details.
  const interactionRow = page.locator("#checks .check-item", { has: page.locator(".check-name", { hasText: /^Interaction$/ }) });
  await expect(interactionRow).toHaveCount(1);
  await expect(interactionRow.locator(".check-state")).not.toHaveText("Not available");
  await expect(interactionRow.locator(".check-detail")).not.toContainText("not taken");
  await expect(page.locator("#runBtn")).toBeEnabled();
});

test("after a failed verdict, Run the inspection re-sends the test and the status line follows the new verdict", async ({ page }) => {
  await openDrill(page);
  const isCompleted = (response) => response.request().method() === "POST" && response.url().endsWith("/api/report")
    && (response.request().postData() || "").includes('"completed":true');
  let failNext = true;
  await page.route("**/api/report", async (route) => {
    if (failNext && (route.request().postData() || "").includes('"completed":true')) {
      failNext = false;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "forced" }) });
      return;
    }
    await route.continue();
  });
  const status = page.locator("#challengeStatus");

  const failed = page.waitForResponse(isCompleted);
  await createKeyboardDriver(page).run();
  expect((await failed).status()).toBe(500);
  await expect(status).toHaveText("The verdict could not be scored. Press Run the inspection to send the interaction test again.");

  const retried = page.waitForResponse(isCompleted);
  await page.locator("#runBtn").click();
  expect((await retried).status()).toBe(200);
  await expect(status).toHaveText("Interaction test complete. The verdict is shown above.");
});

test("the phrase field stays disabled until Start, so nothing can be typed before the test is armed", async ({ page }) => {
  await openDrill(page);
  const field = page.locator(TARGET.phrase);
  await expect(field).toBeDisabled();
  await page.locator(TARGET.start).focus();
  await page.keyboard.press("Enter");
  await expect(field).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(field).toBeFocused();
});
