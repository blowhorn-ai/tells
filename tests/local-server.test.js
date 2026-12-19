// Intent (issue 811): scripts/local-server.mjs is the supported offline server for the Worker and public/: IP lookups
// off, no report storage, the shared cards.css stubbed, optional TLS, host and port flags.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CARDS_STUB_PATH, SHARED_CARDS_URL, parseServerArgs, startLocalServer } from "../scripts/local-server.mjs";

describe("local server flags", () => {
  it("reads host, port, certificate and key, with E2E_PORT as the default port", () => {
    expect(parseServerArgs([], { E2E_PORT: "9001" })).toMatchObject({ host: "127.0.0.1", port: 9001, cert: undefined, keepCardsUrl: false });
    expect(parseServerArgs(["--host", "0.0.0.0", "--port", "8443", "--cert", "c.pem", "--key", "k.pem", "--keep-cards-url"], {})).toMatchObject({
      host: "0.0.0.0", port: 8443, cert: "c.pem", key: "k.pem", keepCardsUrl: true
    });
  });

  it("refuses a certificate without a key, a bad port and an unknown flag", () => {
    expect(() => parseServerArgs(["--cert", "c.pem"], {})).toThrow(/--cert and --key/);
    expect(() => parseServerArgs(["--port", "70000"], {})).toThrow(/--port/);
    expect(() => parseServerArgs(["--nope"], {})).toThrow();
  });
});

describe("local server over HTTP", () => {
  let local;
  beforeAll(async () => {
    local = await startLocalServer({ port: 0 });
  });
  afterAll(() => local.close());

  it("serves the Worker with IP lookups off and no report storage", async () => {
    const check = await (await fetch(`${local.origin}/api/check`)).json();
    expect(check.schema_version).toBe(1);
    expect(check.server.ipIntel).toMatchObject({ provider: "none", enabled: false });
    expect(await (await fetch(`${local.origin}/api/insights`)).json()).toMatchObject({ enabled: false, empty: true });
  });

  it("serves public pages with the shared cards.css pointed at an empty local stub", async () => {
    const page = await (await fetch(`${local.origin}/`)).text();
    expect(page).not.toContain(SHARED_CARDS_URL);
    expect(page).toContain(`href="${CARDS_STUB_PATH}"`);
    const stub = await fetch(`${local.origin}${CARDS_STUB_PATH}`);
    expect(stub.headers.get("content-type")).toMatch(/^text\/css/);
    expect(await stub.text()).toBe("");
  });

  it("serves /checks/ as its index page and redirects /checks to it", async () => {
    expect((await fetch(`${local.origin}/checks/`)).status).toBe(200);
    const redirect = await fetch(`${local.origin}/checks`, { redirect: "manual" });
    expect([redirect.status, redirect.headers.get("location")]).toEqual([307, "/checks/"]);
    expect((await fetch(`${local.origin}/../package.json`)).status).toBe(404);
  });
});

describe("local server options", () => {
  it("keeps the blowhorn.ai stylesheet link when asked, for tests that route it", async () => {
    const local = await startLocalServer({ port: 0, keepCardsUrl: true });
    try {
      expect(await (await fetch(`${local.origin}/`)).text()).toContain(SHARED_CARDS_URL);
    } finally {
      await local.close();
    }
  });
});

describe("local server over TLS", () => {
  let dir;
  let local;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "tells-local-server-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=tells.blowhorn.ai",
      "-addext", "subjectAltName=DNS:tells.blowhorn.ai", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
    local = await startLocalServer({ port: 0, cert: join(dir, "cert.pem"), key: join(dir, "key.pem") });
  });
  afterAll(async () => {
    await local.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers over https with the Worker's check", async () => {
    expect(local.origin).toMatch(/^https:\/\//);
    const body = await new Promise((resolve, reject) => {
      httpsRequest(`${local.origin}/api/check`, { rejectUnauthorized: false }, (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      }).on("error", reject).end();
    });
    expect(body.status).toBe(200);
    expect(JSON.parse(body.text).schema_version).toBe(1);
  });
});
