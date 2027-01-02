import { expect, test } from "@playwright/test";

const human = {
  schema_version: 1,
  verdict: { classification: "likely_human", score: 92, reasons: [] },
  server: { ip: "203.0.113.10", headers: { "user-agent": "Mozilla/5.0" } },
  client: {
    browser: { webdriver: false, historyLength: 4, userAgent: "Mozilla/5.0", languages: ["en"] },
    network: { webrtc: { supported: true, candidates: [{ address: "203.0.113.20", port: 9 }] } }
  }
};

const bot = {
  schema_version: 1,
  verdict: {
    classification: "likely_bot",
    score: 18,
    reasons: [{ id: "navigator_webdriver", severity: "high", message: "navigator.webdriver is true" }]
  },
  server: { ip: "192.0.2.10", headers: { "user-agent": "Mozilla/5.0" } },
  client: { browser: { webdriver: true, userAgent: "Mozilla/5.0", languages: ["en"] } }
};

test("compare loads the same file again after the text box is cleared", async ({ page }) => {
  await page.goto("/compare/");

  await page.locator("#fileA").setInputFiles({
    name: "report.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(human))
  });
  await expect(page.locator("#textA")).toHaveValue(JSON.stringify(human));
  await expect(page.locator("#fileA")).toHaveValue("");

  await page.locator("#textA").fill("");
  await page.locator("#fileA").setInputFiles({
    name: "report.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(human))
  });
  await expect(page.locator("#textA")).toHaveValue(JSON.stringify(human));
});

test("compare view loads, rejects invalid input, and shows a verdict difference", async ({ page }) => {
  const apiCalls = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) apiCalls.push(request.url());
  });

  await page.goto("/compare/");
  await expect(page.getByRole("heading", { level: 1, name: "Compare two reports" })).toBeVisible();
  await expect(page.locator("#verdictDiff")).toContainText("Label, score and reasons");

  await page.locator("#textA").fill("{");
  await page.locator("#textB").fill(JSON.stringify({ nope: true }));
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.locator("#compareStatus")).toContainText("not valid JSON");
  await expect(page.locator("#compareStatus")).toContainText("not a Tells report");
  await expect(page.locator("#verdictDiff")).toContainText("No verdict");

  await page.locator("#textA").fill(JSON.stringify(human));
  await page.locator("#textB").fill(JSON.stringify(bot));
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.locator("#verdictDiff")).toContainText("Looks human");
  await expect(page.locator("#verdictDiff")).toContainText("Looks like a bot");
  await expect(page.locator("#verdictDiff")).toContainText("92");
  await expect(page.locator("#verdictDiff")).toContainText("18");
  await expect(page.locator("#verdictDiff")).toContainText("WebDriver detected");
  await expect(page.locator("#checkDiff")).toContainText("Browser data");
  await expect(page.locator("#compareStatus")).toContainText("Nothing was uploaded");

  const body = await page.locator("#main").innerText();
  expect(body).not.toContain("203.0.113.10");
  expect(body).not.toContain("203.0.113.20");
  expect(body).not.toContain("192.0.2.10");
  expect(apiCalls).toEqual([]);
});

test("confirming a clear prevents a pending file read from restoring its report", async ({ page }) => {
  await page.addInitScript(() => {
    window.pendingFileReads = [];
    window.FileReader = class {
      result = null;
      onload = null;
      abort() {}
      readAsText(file) {
        this.file = file;
        window.pendingFileReads.push(this);
      }
      finish(text) {
        this.result = text;
        this.onload?.();
      }
    };
  });

  await page.goto("/compare/");
  await page.locator("#fileA").setInputFiles({
    name: "report.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(human))
  });
  await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(1);

  await page.getByRole("button", { name: "Clear Report A" }).click();
  await page.getByRole("button", { name: "Confirm clearing Report A" }).click();
  await page.evaluate(() => window.pendingFileReads[0].finish('{"late":true}'));

  await expect(page.locator("#textA")).toHaveValue("");
  await expect(page.getByRole("button", { name: "Clear Report A" })).toBeHidden();
});

test("a newer file read replaces only the pending read in its own slot", async ({ page }) => {
  await page.addInitScript(() => {
    window.pendingFileReads = [];
    window.FileReader = class {
      result = null;
      onload = null;
      abort() {}
      readAsText(file) {
        this.file = file;
        window.pendingFileReads.push(this);
      }
      finish(text) {
        this.result = text;
        this.onload?.();
      }
    };
  });

  await page.goto("/compare/");
  await page.locator("#fileA").setInputFiles({
    name: "old.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}")
  });
  await page.locator("#fileA").setInputFiles({
    name: "new.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}")
  });
  await page.locator("#fileB").setInputFiles({
    name: "other.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}")
  });
  await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(3);

  await page.evaluate(() => {
    window.pendingFileReads[0].finish("old A");
    window.pendingFileReads[2].finish("report B");
    window.pendingFileReads[1].finish("new A");
  });
  await expect(page.locator("#textA")).toHaveValue("new A");
  await expect(page.locator("#textB")).toHaveValue("report B");
});

test("a native click with no preceding press opens the confirmation", async ({ page }) => {
  await page.goto("/compare/");
  await page.locator("#textA").fill(JSON.stringify(human));

  // Native activation only: a click with no pointer or key event before it.
  await page.locator("#gooeyDeleteA .gooey-trigger").evaluate((el) => el.click());

  await expect(page.locator("#gooeyDeleteA .gooey-trigger")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#gooeyDeleteA")).toHaveClass(/gooey-is-open/);
});

test("a native click with no preceding press opens the confirmation at a mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/compare/");
  await page.locator("#textA").fill(JSON.stringify(human));

  await page.locator("#gooeyDeleteA .gooey-trigger").evaluate((el) => el.click());

  await expect(page.locator("#gooeyDeleteA .gooey-trigger")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#gooeyDeleteA")).toHaveClass(/gooey-is-open/);
});

test("emptying a slot closes its confirmation so the next report starts closed", async ({ page }) => {
  await page.goto("/compare/");

  for (const slot of ["A", "B"]) {
    const text = page.locator(`#text${slot}`);
    const gooey = page.locator(`#gooeyDelete${slot}`);
    const trigger = page.getByRole("button", { name: `Clear Report ${slot}` });

    await text.fill(JSON.stringify(human));
    await expect(trigger).toBeVisible();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(gooey).toHaveClass(/gooey-is-open/);

    await text.fill("");
    await expect(gooey).toBeHidden();

    await text.fill(JSON.stringify(bot));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
    await expect(gooey.locator(".gooey-pills")).toHaveAttribute("aria-hidden", "true");
    await expect.poll(() => gooey.locator(".gooey-pill--confirm").evaluate((el) => el.tabIndex)).toBe(-1);
    await expect.poll(() => gooey.locator(".gooey-pill--cancel").evaluate((el) => el.tabIndex)).toBe(-1);
    // Resetting while the slot was hidden must not move focus from the textarea.
    await expect(text).toBeFocused();
  }

  // Slot B's cycle leaves slot A closed and untouched.
  await expect(page.getByRole("button", { name: "Clear Report A" })).toHaveAttribute("aria-expanded", "false");
});

test("mouse and keyboard activation open once with no double toggle", async ({ page }) => {
  await page.goto("/compare/");
  await page.locator("#textA").fill(JSON.stringify(human));
  const trigger = page.getByRole("button", { name: "Clear Report A" });
  await expect(trigger).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  // Mouse: pointerdown opens, so the click that follows must not toggle it shut.
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();

  // Enter opens and moves focus to Cancel; Escape closes back onto the trigger.
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Cancel clearing Report A" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();

  // Space opens again.
  await page.keyboard.press(" ");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("emptying the textarea closes the confirmation even when a file is still selected", async ({ page }) => {
  await page.goto("/compare/");

  for (const slot of ["A", "B"]) {
    const text = page.locator(`#text${slot}`);
    const gooey = page.locator(`#gooeyDelete${slot}`);
    const trigger = page.getByRole("button", { name: `Clear Report ${slot}` });

    await page.locator(`#file${slot}`).setInputFiles({
      name: "report.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(human))
    });
    await expect(text).toHaveValue(JSON.stringify(human));

    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(gooey).toHaveClass(/gooey-is-open/);

    await text.fill("");
    // The chosen file still keeps the trash button visible, but the
    // confirmation opened for the loaded report is closed.
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
    await expect(gooey.locator(".gooey-pills")).toHaveAttribute("aria-hidden", "true");
    await expect.poll(() => gooey.locator(".gooey-pill--confirm").evaluate((el) => el.tabIndex)).toBe(-1);
    await expect.poll(() => gooey.locator(".gooey-pill--cancel").evaluate((el) => el.tabIndex)).toBe(-1);
    await expect(text).toBeFocused();

    await text.fill(JSON.stringify(bot));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
  }

  await expect(page.getByRole("button", { name: "Clear Report A" })).toHaveAttribute("aria-expanded", "false");
});

test("picking a replacement file closes the confirmation before the new file is read", async ({ page }) => {
  await page.addInitScript(() => {
    window.pendingFileReads = [];
    window.FileReader = class {
      result = null;
      onload = null;
      abort() {}
      readAsText(file) {
        this.file = file;
        window.pendingFileReads.push(this);
      }
      finish(text) {
        this.result = text;
        this.onload?.();
      }
    };
  });

  await page.goto("/compare/");

  for (const slot of ["A", "B"]) {
    const text = page.locator(`#text${slot}`);
    const gooey = page.locator(`#gooeyDelete${slot}`);
    const trigger = page.getByRole("button", { name: `Clear Report ${slot}` });
    const fileInput = page.locator(`#file${slot}`);

    let pending = await page.evaluate(() => window.pendingFileReads.length);
    await fileInput.setInputFiles({
      name: "report.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(human))
    });
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);
    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(human)]);
    await expect(text).toHaveValue(JSON.stringify(human));

    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(gooey).toHaveClass(/gooey-is-open/);

    pending = await page.evaluate(() => window.pendingFileReads.length);
    await fileInput.setInputFiles({
      name: "replacement.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(bot))
    });
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);

    // The replacement read is still pending and the old report is still in
    // the textarea, but the confirmation opened for it is already closed.
    await expect(text).toHaveValue(JSON.stringify(human));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
    await expect(gooey.locator(".gooey-pills")).toHaveAttribute("aria-hidden", "true");

    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(bot)]);
    await expect(text).toHaveValue(JSON.stringify(bot));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
  }
});

test("dropping a replacement file closes the confirmation before the new file is read", async ({ page }) => {
  await page.addInitScript(() => {
    window.pendingFileReads = [];
    window.FileReader = class {
      result = null;
      onload = null;
      abort() {}
      readAsText(file) {
        this.file = file;
        window.pendingFileReads.push(this);
      }
      finish(text) {
        this.result = text;
        this.onload?.();
      }
    };
  });

  await page.goto("/compare/");

  for (const slot of ["A", "B"]) {
    const text = page.locator(`#text${slot}`);
    const gooey = page.locator(`#gooeyDelete${slot}`);
    const trigger = page.getByRole("button", { name: `Clear Report ${slot}` });

    let pending = await page.evaluate(() => window.pendingFileReads.length);
    await page.locator(`#file${slot}`).setInputFiles({
      name: "report.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(human))
    });
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);
    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(human)]);
    await expect(text).toHaveValue(JSON.stringify(human));

    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(gooey).toHaveClass(/gooey-is-open/);

    pending = await page.evaluate(() => window.pendingFileReads.length);
    await page.evaluate((slotLetter) => {
      const zone = document.querySelector(`#text${slotLetter}`).closest(".compare-slot");
      const dropped = new File(["{}"], "dropped.json", { type: "application/json" });
      const transfers = new DataTransfer();
      transfers.items.add(dropped);
      zone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfers }));
    }, slot);
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);

    // The dropped read is still pending and the old report is still in the
    // textarea, but the confirmation opened for it is already closed.
    await expect(text).toHaveValue(JSON.stringify(human));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
    await expect(gooey.locator(".gooey-pills")).toHaveAttribute("aria-hidden", "true");

    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(bot)]);
    await expect(text).toHaveValue(JSON.stringify(bot));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
  }
});

test("pasting a replacement over the selected report closes the confirmation", async ({ page }) => {
  await page.goto("/compare/");

  for (const slot of ["A", "B"]) {
    const text = page.locator(`#text${slot}`);
    const gooey = page.locator(`#gooeyDelete${slot}`);
    const trigger = page.getByRole("button", { name: `Clear Report ${slot}` });

    await text.fill(JSON.stringify(human));

    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(gooey).toHaveClass(/gooey-is-open/);

    // Select all of the report text and paste a replacement over it: the
    // text changes from one non-empty report to another, without ever
    // being emptied. insertText is the paste-equivalent input route.
    await text.click();
    await text.selectText();
    await page.keyboard.insertText(JSON.stringify(bot));
    await expect(text).toHaveValue(JSON.stringify(bot));

    // The confirmation opened for the replaced report is closed, and
    // closing it does not move focus out of the textarea.
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
    await expect(gooey.locator(".gooey-pills")).toHaveAttribute("aria-hidden", "true");
    await expect.poll(() => gooey.locator(".gooey-pill--confirm").evaluate((el) => el.tabIndex)).toBe(-1);
    await expect.poll(() => gooey.locator(".gooey-pill--cancel").evaluate((el) => el.tabIndex)).toBe(-1);
    await expect(text).toBeFocused();
  }

  // Slot B's cycle leaves slot A closed and untouched.
  await expect(page.getByRole("button", { name: "Clear Report A" })).toHaveAttribute("aria-expanded", "false");
});

test("a file read finishing closes a confirmation opened while the read was pending", async ({ page }) => {
  await page.addInitScript(() => {
    window.pendingFileReads = [];
    window.FileReader = class {
      result = null;
      onload = null;
      abort() {}
      readAsText(file) {
        this.file = file;
        window.pendingFileReads.push(this);
      }
      finish(text) {
        this.result = text;
        this.onload?.();
      }
    };
  });

  await page.goto("/compare/");

  for (const slot of ["A", "B"]) {
    const text = page.locator(`#text${slot}`);
    const gooey = page.locator(`#gooeyDelete${slot}`);
    const trigger = page.getByRole("button", { name: `Clear Report ${slot}` });
    const fileInput = page.locator(`#file${slot}`);

    let pending = await page.evaluate(() => window.pendingFileReads.length);
    await fileInput.setInputFiles({
      name: "report.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(human))
    });
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);
    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(human)]);
    await expect(text).toHaveValue(JSON.stringify(human));

    // Pick a replacement file; while its read is still pending, open the
    // confirmation for the report still showing in the textarea.
    pending = await page.evaluate(() => window.pendingFileReads.length);
    await fileInput.setInputFiles({
      name: "replacement.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(bot))
    });
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);

    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(gooey).toHaveClass(/gooey-is-open/);

    // The read finishes and replaces the textarea contents directly (no
    // input event): the confirmation opened for the old report closes.
    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(bot)]);
    await expect(text).toHaveValue(JSON.stringify(bot));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(gooey).not.toHaveClass(/gooey-is-open/);
    await expect(gooey.locator(".gooey-pills")).toHaveAttribute("aria-hidden", "true");
    await expect.poll(() => gooey.locator(".gooey-pill--confirm").evaluate((el) => el.tabIndex)).toBe(-1);
    await expect.poll(() => gooey.locator(".gooey-pill--cancel").evaluate((el) => el.tabIndex)).toBe(-1);
  }

  // Slot B's cycle leaves slot A closed and untouched.
  await expect(page.getByRole("button", { name: "Clear Report A" })).toHaveAttribute("aria-expanded", "false");
});

test("a reset while focus is on Confirm or Cancel moves focus to the trash button or textarea", async ({ page }) => {
  await page.addInitScript(() => {
    window.pendingFileReads = [];
    window.FileReader = class {
      result = null;
      onload = null;
      abort() {}
      readAsText(file) {
        this.file = file;
        window.pendingFileReads.push(this);
      }
      finish(text) {
        this.result = text;
        this.onload?.();
      }
    };
  });

  await page.goto("/compare/");

  for (const slot of ["A", "B"]) {
    const text = page.locator(`#text${slot}`);
    const gooey = page.locator(`#gooeyDelete${slot}`);
    const trigger = page.getByRole("button", { name: `Clear Report ${slot}` });
    const confirm = page.getByRole("button", { name: `Confirm clearing Report ${slot}` });
    const cancel = page.getByRole("button", { name: `Cancel clearing Report ${slot}` });
    const fileInput = page.locator(`#file${slot}`);

    let pending = await page.evaluate(() => window.pendingFileReads.length);
    await fileInput.setInputFiles({
      name: "report.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(human))
    });
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);
    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(human)]);
    await expect(text).toHaveValue(JSON.stringify(human));

    // Pick a replacement file; while its read is pending, open the
    // confirmation with Enter (focus moves to Cancel), then Shift+Tab to
    // Confirm, and let the read finish. Finishing replaces the text and
    // resets the confirmation while focus is on a pill.
    pending = await page.evaluate(() => window.pendingFileReads.length);
    await fileInput.setInputFiles({
      name: "replacement.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(bot))
    });
    await expect.poll(() => page.evaluate(() => window.pendingFileReads.length)).toBe(pending + 1);

    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(confirm).toBeFocused();

    await page.evaluate(([index, value]) => window.pendingFileReads[index].finish(value), [pending, JSON.stringify(bot)]);
    await expect(text).toHaveValue(JSON.stringify(bot));
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    // The trash button is visible for the new report, so focus moves to it
    // instead of staying on the now-hidden Confirm pill.
    await expect(trigger).toBeFocused();

    // Reopen (focus moves to Cancel), then empty the slot without focusing
    // the textarea: the reset hides the trash button too, so focus moves
    // to the textarea.
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(cancel).toBeFocused();
    await page.evaluate((slotLetter) => {
      const slotText = document.querySelector(`#text${slotLetter}`);
      const slotFile = document.querySelector(`#file${slotLetter}`);
      slotFile.value = "";
      slotText.value = "";
      slotText.dispatchEvent(new Event("input", { bubbles: true }));
    }, slot);
    await expect(gooey).toBeHidden();
    await expect(text).toBeFocused();
  }

  // Slot B's cycle leaves slot A closed and untouched (A ends hidden, so
  // query its trigger by CSS rather than by role).
  await expect(page.locator("#gooeyDeleteA .gooey-trigger")).toHaveAttribute("aria-expanded", "false");
});
