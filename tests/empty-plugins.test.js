import { describe, expect, it } from "vitest";
import { scoreReport } from "../src/report-verdict.js";

const emptyPluginReasons = (userAgent) => scoreReport({
  server: { userAgent },
  client: { browser: { userAgent, plugins: [] } }
}).reasons.filter((reason) => reason.id === "empty_plugins_chromium");

describe("empty_plugins_chromium", () => {
  it.each([
    ["desktop", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/140.0.3485.54 Safari/605.1.15"],
    ["mobile", "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/140.0.3485.54 Mobile/15E148 Safari/604.1"]
  ])("does not apply to Edge on iPad in %s mode", (_mode, userAgent) => {
    expect(emptyPluginReasons(userAgent)).toEqual([]);
  });

  it.each([
    ["Edge", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/140.0.0.0"],
    ["Chrome", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"]
  ])("still flags desktop %s with zero plugins", (_name, userAgent) => {
    expect(emptyPluginReasons(userAgent)).toMatchObject([{ points: 10, severity: "medium" }]);
  });
});
