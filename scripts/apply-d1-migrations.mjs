// Applies pending D1 migrations before a deploy, and only the ones this repository expects.
// usage: node scripts/apply-d1-migrations.mjs --remote      (the deploy workflow)
//        node scripts/apply-d1-migrations.mjs --local --persist-to <dir>
// Lists the pending migrations first. Any pending name outside EXPECTED_PENDING, or a failed list or apply, exits
// non-zero, so the steps after it (the deploy) never run: a token without D1 rights ships and changes nothing.
// A migration PR adds its file name to EXPECTED_PENDING; once applied, later runs find none pending and apply nothing.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DATABASE = "blowhorn-tells-reports";
export const EXPECTED_PENDING = ["0003_shared_reports.sql"];

export function pendingMigrations(listOutput) {
  return [...new Set(String(listOutput).match(/\b\d{4}_[A-Za-z0-9_-]+\.sql\b/g) || [])];
}

export function decide(listOutput, expected = EXPECTED_PENDING) {
  const pending = pendingMigrations(listOutput);
  const unexpected = pending.filter((name) => !expected.includes(name));
  if (unexpected.length > 0) return { action: "refuse", pending, unexpected };
  return { action: pending.length > 0 ? "apply" : "none", pending, unexpected };
}

function wrangler(args) {
  return execFileSync("pnpm", ["exec", "wrangler", "d1", "migrations", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

export function run(target, expected = EXPECTED_PENDING, runWrangler = wrangler) {
  const listed = runWrangler(["list", DATABASE, ...target]);
  const decision = decide(listed, expected);
  if (decision.action === "refuse") {
    throw new Error(`Refusing to apply: pending migrations ${decision.unexpected.join(", ")} are not expected. Expected at most: ${expected.join(", ") || "none"}.`);
  }
  if (decision.action === "none") {
    console.log("No pending D1 migrations.");
    return decision;
  }
  console.log(`Applying: ${decision.pending.join(", ")}`);
  runWrangler(["apply", DATABASE, ...target]);
  return decision;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(String(error?.message || error));
    process.exit(1);
  }
}
