import { describe, expect, it } from "vitest";
import { analyzeHeaders } from "../src/server-signals.js";

const headers = { accept: "*/*", "accept-language": "en" };
const reasonIds = (ua, extra = {}) => analyzeHeaders({ ...headers, ...extra }, ua).reasons.map((reason) => reason.id);

const EDGE_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/140.0.3485.54 Mobile/15E148 Safari/604.1";
const CHROME_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.7339.39 Mobile/15E148 Safari/604.1";
const FIREFOX_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/143.0 Mobile/15E148 Safari/605.1.15";
const EDGE_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/140.0.0.0";
const EDGE_ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36 EdgA/140.0.0.0";

describe("missing_client_hints", () => {
  it.each([
    ["Edge", EDGE_IOS],
    ["Chrome", CHROME_IOS],
    ["Firefox", FIREFOX_IOS]
  ])("does not expect client hints from %s on iOS", (_name, ua) => {
    expect(reasonIds(ua)).toEqual([]);
  });

  it.each([
    ["desktop", EDGE_DESKTOP],
    ["Android", EDGE_ANDROID]
  ])("still flags %s Edge without client hints", (_name, ua) => {
    expect(reasonIds(ua)).toEqual(["missing_client_hints"]);
    expect(reasonIds(ua, { "sec-ch-ua": '"Microsoft Edge";v="140"' })).toEqual([]);
  });

  it("still flags a User-Agent that carries both the Chrome and EdgiOS tokens", () => {
    expect(reasonIds(`${EDGE_DESKTOP} EdgiOS/140.0`)).toEqual(["missing_client_hints"]);
  });
});
