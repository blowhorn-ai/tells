import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("location", { search: "" });
});

afterEach(() => vi.unstubAllGlobals());

function storageDenied() {
  throw new DOMException("Storage access denied", "SecurityError");
}

describe("the browser collection preference", () => {
  it("keeps an opt-out for later runs when storage is blocked", async () => {
    vi.stubGlobal("localStorage", { getItem: storageDenied, setItem: storageDenied });
    const { isCollectionOn, newRunId, setCollection } = await import("../public/collection.js");

    expect(isCollectionOn()).toBe(true);
    await setCollection(false);
    expect(isCollectionOn()).toBe(false);
    newRunId();
    expect(isCollectionOn()).toBe(false);
    await setCollection(true);
    expect(isCollectionOn()).toBe(true);
  });

  it("uses the visitor's choice when storage is readable but cannot be written", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "on", setItem: storageDenied });
    const { isCollectionOn, setCollection } = await import("../public/collection.js");

    await setCollection(false);
    expect(isCollectionOn()).toBe(false);
  });

  it("remembers the last preference if storage becomes unavailable, and reads it when available again", async () => {
    let stored = null;
    let blocked = false;
    vi.stubGlobal("localStorage", {
      getItem() {
        if (blocked) storageDenied();
        return stored;
      },
      setItem(_key, value) { stored = value; }
    });
    const { isCollectionOn, setCollection } = await import("../public/collection.js");

    await setCollection(false);
    expect(stored).toBe("off");
    blocked = true;
    expect(isCollectionOn()).toBe(false);
    blocked = false;
    stored = "on";
    expect(isCollectionOn()).toBe(true);
  });

  it("keeps the collect=off page parameter authoritative", async () => {
    vi.stubGlobal("location", { search: "?collect=off" });
    vi.stubGlobal("localStorage", { getItem: () => "on", setItem: () => {} });
    const { isCollectionOn, setCollection } = await import("../public/collection.js");

    await setCollection(true);
    expect(isCollectionOn()).toBe(false);
  });
});
