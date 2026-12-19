// Intent: the deploy applies the D1 migration for shared results once, before the Worker is deployed, and only
// when exactly the expected migration is pending. A failed list or apply, or any other pending name, must stop
// the deploy. The listings are real `wrangler d1 migrations list` output.
import { describe, expect, it } from "vitest";
import { DATABASE, EXPECTED_PENDING, decide, pendingMigrations, run } from "../scripts/apply-d1-migrations.mjs";

const table = (names) => `Migrations to be applied:
┌─────────────────────────┐
│ Name                    │
├─────────────────────────┤
${names.map((name) => `│ ${name.padEnd(23)} │`).join("\n├─────────────────────────┤\n")}
└─────────────────────────┘
`;
const fresh = table(["0001_reports.sql", "0002_insights.sql", "0003_shared_reports.sql"]);
const onlyShared = table(["0003_shared_reports.sql"]);
const none = "\n✅ No migrations to apply!\n";

describe("pending migrations", () => {
  it("reads the names out of the table and out of the none message", () => {
    expect(pendingMigrations(fresh)).toEqual(["0001_reports.sql", "0002_insights.sql", "0003_shared_reports.sql"]);
    expect(pendingMigrations(none)).toEqual([]);
  });
});

describe("what the deploy does with the listing", () => {
  it("applies when only the expected migration is pending", () => {
    expect(decide(onlyShared)).toMatchObject({ action: "apply", pending: ["0003_shared_reports.sql"] });
  });

  it("does nothing on a later run, when none is pending", () => {
    expect(decide(none).action).toBe("none");
  });

  it("applies all three when none is recorded, as on the live database whose catalog tables predate the migrations table", () => {
    expect(decide(fresh)).toMatchObject({ action: "apply", pending: ["0001_reports.sql", "0002_insights.sql", "0003_shared_reports.sql"] });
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
    const { calls, wrangler } = record(onlyShared);
    run(["--remote"], EXPECTED_PENDING, wrangler);
    expect(calls).toEqual([["list", DATABASE, "--remote"], ["apply", DATABASE, "--remote"], ["list", DATABASE, "--remote"]]);
  });

  it("throws when the migration is still pending after the apply", () => {
    const { wrangler } = record(onlyShared, true);
    expect(() => run(["--remote"], EXPECTED_PENDING, wrangler)).toThrow(/still pending after apply: 0003_shared_reports.sql/);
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
    const failingApply = (args) => { if (args[0] === "apply") throw new Error("D1 apply failed"); return onlyShared; };
    expect(() => run(["--remote"], EXPECTED_PENDING, failingApply)).toThrow(/apply failed/);
  });
});
