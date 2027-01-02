// Intent: the deploy applies the pending D1 migrations once, before the Worker is deployed, and only the ones
// listed in EXPECTED_PENDING. A failed list or apply, or any pending name outside that list, must stop the deploy. The listings are real `wrangler d1 migrations list` output.
import { describe, expect, it } from "vitest";
import { DATABASE, EXPECTED_PENDING, decide, pendingMigrations, run } from "../scripts/apply-d1-migrations.mjs";

const table = (names) => `Migrations to be applied:
┌─────────────────────────┐
│ Name                    │
├─────────────────────────┤
${names.map((name) => `│ ${name.padEnd(23)} │`).join("\n├─────────────────────────┤\n")}
└─────────────────────────┘
`;
const migrationNames = ["0001_reports.sql", "0002_insights.sql", "0003_shared_reports.sql", "0004_report_agent.sql", "0005_agent_code.sql", "0006_report_opt_outs.sql", "0007_report_archive_attempt.sql"];
const fresh = table(migrationNames);
const onlyOptOuts = table(["0006_report_opt_outs.sql"]);
const none = "\n✅ No migrations to apply!\n";

describe("pending migrations", () => {
  it("reads the names out of the table and out of the none message", () => {
    expect(pendingMigrations(fresh)).toEqual(migrationNames);
    expect(pendingMigrations(none)).toEqual([]);
  });
});

describe("what the deploy does with the listing", () => {
  it("applies when only the expected migration is pending", () => {
    expect(decide(onlyOptOuts)).toMatchObject({ action: "apply", pending: ["0006_report_opt_outs.sql"] });
  });

  it("does nothing on a later run, when none is pending", () => {
    expect(decide(none).action).toBe("none");
  });

  it("applies all known migrations when none are recorded", () => {
    expect(decide(fresh)).toMatchObject({ action: "apply", pending: migrationNames });
  });

  it("refuses an unlisted migration even when the listed ones are pending too", () => {
    expect(decide(table(["0001_reports.sql", "0004_something.sql"]))).toMatchObject({ action: "refuse", unexpected: ["0004_something.sql"] });
  });

  it("refuses a migration nobody listed as expected", () => {
    expect(decide(table(["0004_something.sql"])).action).toBe("refuse");
  });
});

describe("running it", () => {
  const record = (listing, stuck = false) => {
    const calls = [];
    let applied = false;
    return {
      calls,
      wrangler: (args) => {
        calls.push(args);
        if (args[0] === "apply") applied = true;
        return args[0] === "list" ? (applied && !stuck ? none : listing) : "";
      },
    };
  };

  it("lists, then applies once, against the named database and target", () => {
    const { calls, wrangler } = record(onlyOptOuts);
    run(["--remote"], EXPECTED_PENDING, wrangler);
    expect(calls).toEqual([["list", DATABASE, "--remote"], ["apply", DATABASE, "--remote"], ["list", DATABASE, "--remote"]]);
  });

  it("throws when the migration is still pending after the apply", () => {
    const { wrangler } = record(onlyOptOuts, true);
    expect(() => run(["--remote"], EXPECTED_PENDING, wrangler)).toThrow(/still pending after apply: 0006_report_opt_outs.sql/);
  });

  it("never applies when nothing is pending", () => {
    const { calls, wrangler } = record(none);
    run(["--remote"], EXPECTED_PENDING, wrangler);
    expect(calls.map((call) => call[0])).toEqual(["list"]);
  });

  it("throws before applying when the pending set is not the expected one", () => {
    const { calls, wrangler } = record(table(["0001_reports.sql", "0005_extra.sql"]));
    expect(() => run(["--remote"], EXPECTED_PENDING, wrangler)).toThrow(/0005_extra.sql/);
    expect(calls.map((call) => call[0])).toEqual(["list"]);
  });

  it("lets a failed list or apply stop the deploy by throwing", () => {
    expect(() => run(["--remote"], EXPECTED_PENDING, () => { throw new Error("Authentication error [code: 10000]"); })).toThrow(/Authentication/);
    const failingApply = (args) => { if (args[0] === "apply") throw new Error("D1 apply failed"); return onlyOptOuts; };
    expect(() => run(["--remote"], EXPECTED_PENDING, failingApply)).toThrow(/apply failed/);
  });
});
