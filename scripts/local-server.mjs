#!/usr/bin/env node
// Serves the real Worker (src/worker.js) and public/ from this checkout with no network: IP lookups are off
// (IP_INTEL_PROVIDER "none"), no report is stored (no REPORTS or DB binding), the rate limiter always allows, and
// the shared cards.css that public pages link from blowhorn.ai is answered by an empty stub instead.
// The end-to-end suite starts it through playwright.config.js; a release check can start it with a certificate to
// serve the pages over TLS under another host name.
//
// Usage: node scripts/local-server.mjs [--host 127.0.0.1] [--port 8788] [--cert cert.pem --key key.pem]
//                                      [--keep-cards-url]
// E2E_PORT sets the default port. With --cert and --key the server speaks HTTPS; giving only one is an error.
// --keep-cards-url leaves the blowhorn.ai stylesheet link in the pages, for tests that route that URL themselves.

import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import worker from "../src/worker.js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const publicRoot = join(repoRoot, "public");

export const SHARED_CARDS_URL = "https://blowhorn.ai/assets/brand/cards.css";
export const CARDS_STUB_PATH = "/assets/brand/cards.css";
const DEFAULT_PORT = 8788;

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2"
};

export const USAGE = `Usage: node scripts/local-server.mjs [--host 127.0.0.1] [--port 8788] [--cert cert.pem --key key.pem] [--keep-cards-url]`;

export function parseServerArgs(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: env.E2E_PORT || String(DEFAULT_PORT) },
      cert: { type: "string" },
      key: { type: "string" },
      "keep-cards-url": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false }
    },
    strict: true
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port must be 0-65535, got ${JSON.stringify(values.port)}`);
  if (Boolean(values.cert) !== Boolean(values.key)) throw new Error("--cert and --key go together");
  return { host: values.host, port, cert: values.cert, key: values.key, keepCardsUrl: values["keep-cards-url"], help: values.help };
}

// Resolves with the listening server and the origin it serves. A port of 0 takes a free one.
export async function startLocalServer({ host = "127.0.0.1", port = DEFAULT_PORT, cert, key, keepCardsUrl = false } = {}) {
  const tls = Boolean(cert && key);
  const handler = (nodeRequest, nodeResponse) => handle(nodeRequest, nodeResponse, { tls, keepCardsUrl });
  const server = tls
    ? createHttpsServer({ cert: readFileSync(cert), key: readFileSync(key) }, handler)
    : createHttpServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return { server, origin: `${tls ? "https" : "http"}://${host.includes(":") ? `[${host}]` : host}:${address.port}`, close: () => closeServer(server) };
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

async function handle(nodeRequest, nodeResponse, { tls, keepCardsUrl }) {
  try {
    const url = new URL(nodeRequest.url, `${tls ? "https" : "http"}://${nodeRequest.headers.host || "localhost"}`);
    if (!keepCardsUrl && url.pathname === CARDS_STUB_PATH) {
      nodeResponse.writeHead(200, { "content-type": CONTENT_TYPES[".css"] });
      nodeResponse.end("");
      return;
    }
    const body = await readNodeRequestBody(nodeRequest);
    const request = new Request(url, {
      method: nodeRequest.method,
      headers: normalizeNodeHeaders(nodeRequest.headers),
      body
    });
    let response = await worker.fetch(request, createWorkerEnv(), {});
    if (!keepCardsUrl) response = await withLocalCards(response);
    await sendResponse(nodeResponse, response);
  } catch (error) {
    nodeResponse.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    nodeResponse.end(String(error?.stack || error));
  }
}

// Points the pages' shared stylesheet link at the stub this server answers, so a page loads with no request
// leaving the machine.
async function withLocalCards(response) {
  if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
  const html = (await response.text()).replaceAll(SHARED_CARDS_URL, CARDS_STUB_PATH);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(html, { status: response.status, headers });
}

function createWorkerEnv() {
  return {
    IP_INTEL_PROVIDER: "none",
    API_RATE_LIMITER: {
      async limit() {
        return { success: true };
      }
    },
    ASSETS: {
      fetch: serveAsset
    }
  };
}

// Mirrors Workers Assets with its default html_handling, "auto-trailing-slash": "/dir/" serves
// dir/index.html and "/dir" redirects to "/dir/", so the /checks/ and /agents/ pages load as in production.
async function serveAsset(request) {
  const url = new URL(request.url);
  const decoded = decodeURIComponent(url.pathname);
  const filePath = normalize(join(publicRoot, decoded.endsWith("/") ? `${decoded}index.html` : decoded));
  const relativePath = relative(publicRoot, filePath);

  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    return new Response("Not found", { status: 404 });
  }

  try {
    const content = await readFile(filePath);
    return new Response(content, {
      headers: {
        "content-type": CONTENT_TYPES[extname(filePath)] || "application/octet-stream"
      }
    });
  } catch (error) {
    if (error?.code === "EISDIR" || (error?.code === "ENOENT" && !extname(decoded) && await isFile(join(filePath, "index.html")))) {
      return new Response(null, { status: 307, headers: { location: `${url.pathname}/${url.search}` } });
    }
    if (error?.code !== "ENOENT") throw error;
    return new Response("Not found", { status: 404 });
  }
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function normalizeNodeHeaders(headers) {
  const out = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) out.append(name, item);
    } else if (value != null) {
      out.set(name, value);
    }
  }
  return out;
}

async function readNodeRequestBody(request) {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

async function sendResponse(nodeResponse, response) {
  nodeResponse.statusCode = response.status;
  response.headers.forEach((value, name) => {
    nodeResponse.setHeader(name, value);
  });

  if (!response.body) {
    nodeResponse.end();
    return;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  nodeResponse.end(buffer);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  let options;
  try {
    options = parseServerArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
  } else {
    const { origin } = await startLocalServer(options);
    console.log(`Blowhorn Tells local server listening on ${origin}`);
  }
}
