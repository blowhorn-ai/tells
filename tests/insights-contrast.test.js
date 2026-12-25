import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ratio, resolve, SCHEMES } from "../scripts/contrast.mjs";

// The insights report's text colours must reach WCAG AA (4.5:1) on every surface they sit on,
// in both colour schemes and on the cream paper card (the false alarm card, which stays light in
// dark mode). Each selector's colour token is read from public/insights/insights.css and resolved
// against the same token tables that tests/contrast.test.js checks.

const css = readFileSync(new URL("../public/insights/insights.css", import.meta.url), "utf8");

function colourToken(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`no rule for ${selector}`);
  const color = /(?:^|[\s;])color:\s*var\(--([a-z0-9-]+)\)/.exec(match[1]);
  if (!color) throw new Error(`no colour token in ${selector}`);
  return color[1];
}

const selectors = [".insights-page .note", ".insights-page .status", ".insights-page .big", ".insights-page .down", ".insights-page .up", ".insights-page .card .label"];

it("keeps insights label, note, status and big-number text at 4.5:1 or better in both themes and on the paper card", () => {
  for (const selector of selectors) {
    const token = colourToken(selector);
    for (const scheme of SCHEMES) {
      const fg = resolve(token, scheme.table);
      for (const [surface, bg] of Object.entries(scheme.surfaces)) {
        expect(ratio(fg, bg), `${scheme.name}: ${selector} --${token} ${fg} on ${surface} ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});
