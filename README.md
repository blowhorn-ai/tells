# Blowhorn Tells

**Am I a Bot?** A free check of what websites can see about your browser: the bot-detection and fingerprinting signals a site can read, explained in plain words.

It runs at [tells.blowhorn.ai](https://tells.blowhorn.ai) as one Cloudflare Worker with static assets. Use it to test your own browser, or point your Playwright, Puppeteer, Selenium or extension script at it and read the JSON result.

## Harness read path

Read the finished report from the page. The Checks performed section filters by status (All, Pass, Warning, Fail, Not available) with live counts; filtering is display-only and does not change the report, scoring, or exports. The Raw report panel, `pre#jsonOut` with `[data-tells-report="raw"]`, is the full `/api/report` response as JSON text. Parse that text. The interaction report is at `/client/interaction`, and its check statuses are the ones the server derived. It is complete when `/client/interaction/task/completed` is true. Before Submit, that element holds `No report yet.` or a report whose interaction is not completed.

## What it checks

**Server.** Request headers (sensitive values redacted), client IP and Cloudflare connection data (country, colo, ASN, protocol, RTT), proxy-style headers (`Forwarded`, `Via`, `X-Forwarded-*` and similar), a datacenter ASN heuristic, optional IP intelligence for proxy, VPN, Tor and datacenter addresses, and managed bot fields when Cloudflare Bot Management is present (the production zone does not have the add-on, so the Managed bot score and TLS fingerprint rows are not shown or counted there, and `managed_bot_score` is never listed under `verdict.coverage.unchecked`).

**Browser.** `navigator` facts and client hints, permissions, storage, screen and viewport, locale and timezone, automation globals and headless markers, prototype and getter checks, plugin consistency, canvas, WebGL, audio, font and CSS media fingerprints, WebGPU, `performance.memory`, Resource Timing, DRM, speech voices, Permissions Policy, sensors, media constraints, a capped, display-only catalog of known extension probes (Blowhorn's own extension among them, whose files must stay unreachable from a page), display-only page markers that some extensions leave in any browser and the names wallets announce for themselves (`schemas/extension-markers.json`), foreign full-viewport overlays, the page traces a browser agent leaves in a tab (fixed ids where a version exposes them, and the bare shadow host of the Claude in Chrome 1.0.125 working indicator, which depends on the extension's current markup), counts of mouse events with a twist or zero pressure, the display-only side-chrome width gap, WebRTC candidates and browser-to-edge latency.

**Cross-context consistency.** The same facts read in the window, a Web Worker, a Service Worker and a same-origin iframe must agree, and the request headers must agree with what the browser reports.

**Fingerprint protection.** Canvas, WebGL, audio, fonts and voices are each read three times in the window and once in a same-origin iframe, and canvas and WebGL once more in a Web Worker. A solid-colour canvas and a constant audio signal act as controls. Each surface is classed as stable, randomized per session, randomized per read, blocked, or inconsistent between contexts, and only those counts and classes are sent. The Worker re-derives the class. A surface that reads differently in the window than in a worker or iframe scores `fingerprint_context_inconsistent`. Randomization is reported as `fingerprint_randomized` at 0 points, because privacy browsers randomize too.

**Tracker blocking.** A hidden frame from another site writes one fixed test cookie, reads it back and deletes it, then asks `document.hasStorageAccess()`. Third-party cookies read allowed, kept per site (partitioned, as in Firefox by default) or blocked. Do Not Track comes from `navigator.doNotTrack` and the `DNT` header. Both are reported at 0 points as `third_party_cookies_blocked` and `do_not_track_on`, because privacy settings are not a bot signal. The cookie test needs a second site to frame, so it reads not measured until one is set up (see Deploy). Local runs on `127.0.0.1` frame `localhost`, which browsers treat as another site.

**DNS resolver.** The page asks `edns.ip-api.com` which resolver looked up a one-off name for the browser. The Worker places the resolver in a country and compares it with the request's country. The same country, the request address itself, or a public DNS service such as Google, Cloudflare or Quad9 passes. A resolver in another country raises `dns_resolver_country_mismatch`, which scores 0 points until real human runs have calibrated it, so it warns on the row and in the verdict line and never changes the score. A lookup that failed, a blocked request or an unplaceable country reads as not available, never as a pass. This reads the resolver the browser used; it does not test for leaks around a VPN client's own tunnel.

**One-line verdict.** `verdict.one_line` on the `/api/check` and `/api/report` bodies is one sentence to quote, such as `Looks human: 96/100, no signals flagged; 6 of 6 evidence checks ran.` The Worker builds it from the score, the reasons and the coverage, so it names the checks that did not run (`not run: ...`), says "no signals flagged" without qualification only when every evidence check ran, and names the largest signal when any fired. It appears under the score on the page. It is not stored in the reports catalog or shared copies, and it is not a verdict input. The verdict card also includes a collapsed-by-default `"How was this verdict calculated?"` disclosure built strictly from the server-returned `verdict` fields (`score`, `reasons`, `category_caps`, `classification_rule`, `coverage`) without changing scoring or exports.

**Behavior.** A transparent score from pointer, key, scroll, focus and frame timing. The Worker derives that score from the evidence the page posts and uses the derived score in the verdict. An optional interaction test (press Start, type one fixed phrase, press Submit or Enter in the field; Enter or Space on either button also works) adds 15 checks of event order, click geometry, press length, key rhythm, focus and blur, and tab visibility, which stay warn-only until calibrated. Calibration on completed human runs is gated in `public/interaction-checks.js` (`INTERACTION_CALIBRATION`: the minimum run count, the count and window behind it) and fitted by `scripts/calibrate.mjs --interaction`, which refuses to adopt thresholds from fewer than 20 completed human runs or from a split half that disagrees with itself, and prints before and after verdict counts for a flag flip.

## API for scripts

Server-only quick check, useful from Node or curl:

```bash
curl https://tells.blowhorn.ai/api/check
```

| Route | Method | Returns |
|---|---|---|
| `/api/check` | GET | Server-side signals and a verdict |
| `/api/ping` | GET | Latency sample (the page calls it while it collects) |
| `/api/report` | POST | Full verdict for a client report the page collected |
| `/api/share` | POST | A private link to a redacted copy of a result, after the visitor presses Share this report |
| `/s/<id>` | GET | The shared result page, until it expires (never indexed) |
| `/api/insights?window=7\|30\|90` | GET | The insights report for that window: its cards, `as_of` day and `built_at` time |
| `/api/insights/refresh` | POST | When a rebuild is due (outside the six-hour guard), prunes expired shares and rows, compacts waiting reports, then rebuilds the insights windows. Same budget check as the scheduled job. Does not publish when compaction fails or is still behind. Bearer token required. Status only, no report contents |

`GET /api/check` and `POST /api/report` success bodies include `schema_version` (integer `1`). `POST /api/report` takes a JSON object of client readings; a scalar or array body is a 400 (an empty body scores with a null `client`), so a 200 body always matches the report schema. The report schema is `schemas/report.schema.json` and the check schema is `schemas/check.schema.json` (draft 2020-12, `$id` under `https://tells.blowhorn.ai/schemas/v1/`). The check body is the report body without `client` and `detections`. Download JSON and Copy JSON serialize that response, including `schema_version`. Check rows, `server.cloudflareBotManagement`, the interaction report, fingerprint stability, extension discovery (`schemas/extension-discovery.schema.json`, echoed at `client.surfaces.extensions` when the page collected it) and the in-browser report comparison have their own schemas in `schemas/`; unit tests validate the real Worker output against them. Extension discovery is display-only: catalog version, method, probe results, inconclusive rows, and plain-language insights. Stored catalog rows omit those probe hits.

## Methodology

[/methodology/](https://tells.blowhorn.ai/methodology/) explains the 0-100 score, the pass, warning, and fail verdict, and which version a number belongs to. Scoring happens on the server. `schema_version` is on the success bodies above. The check catalog's `catalog_version` and [/checks/changelog/](https://tells.blowhorn.ai/checks/changelog/) name the checks. Scores are only comparable across the same `schema_version`, and across the same catalog when you cite a check.

The penalty weights and the 75/45 verdict thresholds are checked against a labelled set (#117): the 39 redacted automation captures in `tests/e2e/fixtures/captures/` as bots, and the 5 known-good browser reports in `tests/e2e/fixtures/known-good-browsers.js` as humans. `pnpm calibrate:labelled` assembles that set (`scripts/labelled-set.mjs`) and scores it (`scripts/calibrate.mjs`), and `tests/labelled-set.test.js` pins the numbers below in the unit suite CI already runs, so a weight or threshold change has to update this table in the same change. The human rows are constructed reports, not real captures, so the false-alarm line only says the constructed corpus still passes. IP intelligence and Cloudflare bot management score nothing in this run; the fixtures carry no IP.

| Labelled set, 2026-12-15 | Result |
| --- | --- |
| Bot recall (flagged suspicious or likely_bot) | 26/39, 66.7% (95% interval 51.0% to 79.4%) |
| Human false alarms | 0/5, 0.0% (95% interval 0.0% to 43.4%) |
| Bots not flagged | nodriver 3/3, patchright-headed 3/3, stagehand 3/3, undetected-chromedriver 3/3, camoufox 1/3 |
| Score threshold sweep | recall 61.5% at 50-75, 66.7% at 80-85, 97.4% at 90, false alarms 0% throughout on the constructed humans |

No weight or threshold changes on this table: the bot side is real but small, and the human side is 5 constructed reports, so a threshold raised toward 90 would be fitted to reports built to score 100. The follow-up that unlocks a threshold change is real human captures (the #105 human baseline and privacy-browser captures) in the manifest, where the builder picks them up automatically.

## Compare two saved reports

Open [/compare/](https://tells.blowhorn.ai/compare/) and paste or drop two files from Download JSON. The diff runs in the browser: verdict label, score and reasons, each check row's status and summary, and the flag groups the result page shows. Nothing is posted and nothing is stored. If `schema_version` is missing or the two versions differ, the page warns that scores are only comparable across the same version, and still diffs overlapping fields. A file that is not a Tells report is named as such. IP addresses, WebRTC candidates, history length, extension probe results, fingerprint hashes, GPU vendor and renderer, and font lists are omitted even when an older download still has them.

The open check catalog is [`schemas/check-catalog.json`](schemas/check-catalog.json) (schema [`schemas/check-catalog.schema.json`](schemas/check-catalog.schema.json)). `catalog_version` is **1.3.0**. It lists every check row and every scored reason that already ships, including not-available rows and the 0-point `fingerprint_randomized` reason. The [/checks/changelog/](https://tells.blowhorn.ai/checks/changelog/) page records that version. `node scripts/generate-check-pages.mjs` writes the [/checks/](https://tells.blowhorn.ai/checks/) index and each catalog check page from that file. `tests/generate-check-pages.test.js` fails if a catalog check has no page, if a page drifts from the catalog, or if the index omits a check. `/checks/changelog/` and `/checks/platforms/` stay hand-written. The catalog is not a field on `/api/report`.

API routes are rate limited at the Worker edge by route and client IP (30 calls a minute by default).

## CLI

Install once, then run `tells`:

```bash
npm i -g blowhorn-tells
tells
tells --server-only
```

or with Homebrew (it pulls in `node`):

```bash
brew install blowhorn-ai/tap/tells
tells
```

The npm package is [`blowhorn-tells`](https://www.npmjs.com/package/blowhorn-tells); the command it puts on PATH is `tells`. The Homebrew formula lives in the [blowhorn-ai/homebrew-tap](https://github.com/blowhorn-ai/homebrew-tap) tap. To run the default branch once without a global install:

```bash
npx github:blowhorn-ai/tells
npx github:blowhorn-ai/tells --server-only
```

From a checkout, `bin/tells.js` is the same command (`package.json` `bin`):

```bash
node bin/tells.js
node bin/tells.js --url http://127.0.0.1:8787
node bin/tells.js --server-only
```

The command does not store the report. [`schemas/cli-release.json`](schemas/cli-release.json) (schema [`schemas/cli-release.schema.json`](schemas/cli-release.schema.json)) is the source of truth for the package, command, tap and formula names and the install commands above; `tells --help` prints its install lines.

Stdout is the JSON body and nothing else. The default run opens the page in headless Chromium with Playwright and prints the text of `[data-tells-report="raw"]`, which is the `POST /api/report` body (`schemas/report.schema.json`, `schema_version` 1). `--server-only` skips the browser and prints `GET /api/check` (`schemas/check.schema.json`, `schema_version` 1). `--compact` prints one JSON line. Stderr is a single line, `<classification> score=<n>`.

Playwright is optional. It is a dev dependency in this checkout so a local browser run can load it, and it is not a dependency of the `blowhorn-tells` package, so `npm i -g blowhorn-tells`, `brew install blowhorn-ai/tap/tells` and `npx github:blowhorn-ai/tells` do not install it. Chromium itself is not bundled. `--server-only` does not need a browser or anything else. For the browser run after an npm install, add Playwright globally next to `tells` (Node finds it there):

```bash
npm i -g playwright
npx playwright install chromium
tells
```

A Homebrew install keeps `tells` in its own prefix, where Node cannot find Playwright, so use the npm install for browser runs. A live browser pass from a checkout:

```bash
pnpm exec playwright install chromium
node bin/tells.js --url http://127.0.0.1:8787
```

Start `pnpm dev` first when the URL is local. If Playwright or Chromium is missing, the browser run exits 2 and prints the install step. CI that cannot install a browser should run the unit tests (`pnpm test`) and, if it wants a live request, `tells --server-only` (or `node bin/tells.js --server-only` from a checkout).

| Exit | Meaning |
|---|---|
| 0 | `likely_human`, or `--help` / `-h` or `--version` / `-V` (output on stdout) |
| 1 | Usage error |
| 2 | The run failed, or the body is not `schema_version` 1 |
| 3 | `suspicious` |
| 4 | `likely_bot` |

A stock headless browser is expected to exit 4. That means the check finished. `tells --help` prints the same codes.

## Privacy

This is not a "nothing leaves your browser" checker. Scoring happens on the server, so the readings have to get there. This is what happens on each run:

- The page runs its checks on load and posts the readings to `/api/report`. The Worker scores them and returns the report. Unless the visitor opts out, it also keeps a redacted copy of the report for 90 days (see below). Workers observability is off in `wrangler.json`, so there are no request logs.
- The Worker sends the visitor's IP address, and nothing else, to ipapi.is to check for datacenter, proxy, VPN and Tor addresses. `/api/check`, `/api/report` and `/api/share` all do this; `/api/ping` does not. Set `IP_INTEL_PROVIDER=none` to turn it off.
- The Worker also checks a public IPv4 address against two spam lists, SpamCop and PSBL, by sending the reversed address as a DNS query to Cloudflare's DNS-over-HTTPS resolver. Only lists that name an address for spam it sent are queried, never lists that name residential or dynamic addresses. Set `IP_BLACKLIST_PROVIDER=none` to turn this off on its own; `IP_INTEL_PROVIDER=none` turns it off too.
- The WebRTC check asks Google's public STUN server (`stun.l.google.com`) for the browser's address, as any WebRTC page can.
- The DNS resolver check has the browser fetch `https://edns.ip-api.com/json`, a free public service that answers from its own DNS server and names the resolver that looked up the one-off name. The service sees the visitor's IP address, as any site the browser opens does. The page posts the resolver's address and label with the other readings; the Worker sends that resolver address, never the visitor's, to the IP-intelligence provider to place it in a country, unless the resolver is the request address or names a public DNS service. Set `IP_INTEL_PROVIDER=none` and the country lookup stops, so the row reads not available. The resolver address is in the report the visitor downloads and is never in the stored reports catalog, a shared copy or a capture fixture. No service in this check bills per use, and it adds no hosting.
- Once a probe site is set up for the tracker-blocking check (none is yet), the page loads a hidden frame from that site. The frame writes one fixed test cookie, reads it back and deletes it, and tells the page only allowed, kept per site or blocked. Turning it on adds this to the footer.

### The reports catalog

Collection is on by default. For each run the Worker keeps one redacted row in Cloudflare D1 (`migrations/0001_reports.sql`): the verdict score and classification, the reason ids, the detection rows, the schema and check catalog versions, a browser and operating system family, the country, a datacenter flag, the time, and, for a browser agent only, which agent was observed or claimed (`src/agent-identity.js`). It never keeps the IP address, headers, WebRTC addresses, fingerprint values, the page address or the referrer. The allow list in `src/report-catalog.js` is the whole record. A visit flagged as an agent (`honeypot_triggered` or a browser agent's traces) also gets a one-way code, an HMAC of browser, screen and graphics traits (`src/agent-recognition.js`), so the same setup is recognized on a later visit; the traits themselves are not stored. Opting out removes only the current run's row; earlier rows, with their codes, stay until they expire. The key is the Worker secret `AGENT_CODE_SECRET`, which the deploy workflow copies from the GitHub Actions secret of the same name. Without it no code is made, and changing it changes every code. Apart from a detected browser agent, extension results are not on that row and not in R2. The one trace of them is the extension tracker's daily totals (below).

Once an hour a cron (`scheduled` in `src/worker.js`, `src/report-store.js`) turns the waiting rows into daily aggregates (`agg_counts`, kept forever) and writes one gzipped NDJSON object per hour of data to R2. R2 write operations therefore follow the clock, not traffic. At 03:xx UTC the job starts by deleting rows and objects past retention. Catalog rows expire after 90 days even if they are still waiting for compaction. When the budget fills, the job can delete already aggregated rows and objects sooner. If a waiting row expires, compaction skips it, so it may never contribute to the daily aggregates. When an insights rebuild is due, `POST /api/insights/refresh` runs the same cleanup before compaction (see Insights report). A deleted row stays restorable by the site owner for up to 7 more days (Cloudflare D1 Time Travel, always on). The total number of reports collected is a monotonic counter (the sum of `ledger.accepted`, never pruned), shown on the page and at `GET /api/stats`.

**No storage or network fee, ever.** Cloudflare has no hard spend cap, so the limits are in code (`src/report-budget.js`, design in issue #108). Every budget is 50% of a free allowance. A ledger counts what the Worker writes, and the mode below follows the fullest budget. If a counter cannot be read, or `COLLECT_DISABLED=1` is set, nothing is written.

| Budget used | Mode | What it does |
| --- | --- | --- |
| under 60% | normal | catalog row, aggregates, raw object, 90-day retention |
| 60% | tighten | raw and catalog retention drops to 30 days |
| 70% | sample | raw kept for 1 in 4 runs and every run with 3 or more reasons; retention 14 days |
| 85% | aggregate | catalog rows and aggregates only, no raw |
| 95% | count | only the daily counter |
| 100%, or unreadable | off | nothing is written |

Budgets: 5,000 accepted reports a day, 50,000 D1 rows written a day (an index row counts, and each report costs about 8 over its life, plus one for a run with extension checks and one per extension counted, five at most, so 14 at most: a crafted flood could fill the write budget at about 3,570 runs instead of 6,250, and collection would then stop), 5 GB of raw in R2, 500,000 R2 write operations a month. Visitors never read R2. Stay on the Workers Free plan, use Standard storage only, and add no other billable binding: a test fails if `wrangler.json` gains anything outside the D1 `REPORTS` and R2 `RAW` bindings.

**Extension tracker totals (#207).** When a run is stored, the same batch adds daily totals to `agg_counts` (`src/extension-counts.js`): one for "this run reported extension checks" (`extrun`) and one for each product found (`ext`), once per run. One run counts at most five products (`EXTENSION_MAX_PRODUCTS`), the first five in product id order. Any past that are not counted, so a browser with more than five of them is undercounted, but the run still counts in `extrun`. The only keys are product ids from the probe catalog (`schemas/extension-probes.json`) and the page-marker catalog (`schemas/extension-markers.json`). A wallet's self-reported name, an extension id, a URL or any other visitor text is never a key, and a product that is in neither catalog is dropped. Each counter is guarded by the same `changes()` check as the ledger, so a retried run is counted once, and each one is a D1 row written in the ledger. An opted-out run, a run in `count` or `off` mode and a run that was not stored add nothing. The insights card shows a product only from 5 runs in the window, and leaves it out of the by-week view when any week found it in 1 to 4 runs.

A visitor opts out in the page footer ("Keep a redacted copy of my reports", kept in this browser only), with `?collect=off` on the page address, or with `tells --no-collect`. The Global Privacy Control signal is not treated as an opt-out. An opted-out run is not stored. Turning the footer setting off also removes the copy of the run already posted on that page (`POST /api/report/forget`). A successful request removes the catalog row and records a temporary marker in the same database transaction so a pending write cannot restore it. The marker holds only the run ID and an expiry 24 hours later. The daily prune deletes expired markers. If removal cannot be confirmed, the footer says so and collection stays off for future runs. Any daily aggregates, extension totals, and hourly R2 objects already written follow their existing retention. The total collected does not go down, and the removal is counted separately.

The hourly archive job reserves each chunk before writing it. If an opt-out or retention cleanup deletes a report during the write, the job discards the affected archive and retries the remaining reports. The opt-out endpoint only confirms removal once the overlapping archive attempt is resolved. An interrupted job's reservation can be recovered after 30 minutes. Recovery replaces its reserved objects with empty archives so a delayed write cannot restore the report.

### Insights report

[/insights/](https://tells.blowhorn.ai/insights/) is not a built page. The Extensions found card (#207) ranks the share of runs with extension checks that found each product, with a by-week view and View as table, for the 7, 30 and 90 day windows. It reads the extension totals described above, lists a product only from 5 runs in the window, and says that detection is partial and that it is a sample of visitors. A product that any week found in 1 to 4 runs is left out of every week of the by-week view, because the window total minus the other weeks would give that count. It reuses the checks cast image for its share card. The Worker's hourly scheduled job (`scheduled` in `src/worker.js`) rebuilds the report from the daily aggregates at most every six hours (`refreshInsights` in `src/insights-store.js`) and stores one payload per window in the D1 table `insights_snapshot`. `GET /api/insights` reads that row. The response is cached for at most an hour, and for less when the report would turn 24 hours old sooner. The share-card SVGs are cached the same way, with the snapshot's `built_at` on `Last-Modified`. A cached report older than 24 hours, or an empty response from before the first build, is not served: that data center reads the stored row instead. A cached share card without `Last-Modified`, or with one older than 24 hours, is a miss. `as_of` is the report's day and `built_at` the time it was built. A deploy does not change the figures, and the figures do not wait for a deploy.

The scheduled rebuild still runs when the compaction step before it fails, and that run still fails so the error is recorded. It does not rebuild while the budget mode is `off` (a full budget or an unreadable ledger), because nothing is written then.

`.github/workflows/insights-freshness.yml` reads the live report twice a day (09:41 and 21:41 UTC) with a normal GET, the same request the page makes. When every window is 24 hours old or newer, the run succeeds and does nothing else. When the first read is only transport errors or HTTP errors, it reads once more after a short wait and succeeds if that read is fresh. When any window is older than 24 hours, was never built, or is still unreadable, the run calls `POST /api/insights/refresh` (120 second timeout). A 429 waits for `Retry-After` (at most 60 seconds, or 60 when the header is missing) and tries the POST once more. When a rebuild is due, that endpoint prunes expired shares and reports, runs the same `compactReports` as the scheduled job, then `refreshInsights`, under the same six-hour guard and the same budget check (a report older than a day is past the guard). If compaction fails, or eligible reports from before the current hour are still waiting after it, the endpoint does not publish a new snapshot. On success it deletes the cached `/api/insights` and `/insights/card/<id>.svg` responses in that data center. The run checks the live report again, a few times, and succeeds only when it is now fresh. It fails if `INSIGHTS_REFRESH_SECRET` is missing, or if the live report is still stale after the refresh.

The refresh call takes an empty JSON body and an `Authorization: Bearer` token. The token is the Worker secret `INSIGHTS_REFRESH_SECRET`, compared in constant time, and the route answers 503 when that secret is not set. It is rate limited with the other API routes. The response is status only (`ok`, whether it rebuilt or skipped, and `built_at` per window). The Worker checks it against `schemas/insights-refresh-response.schema.json` before sending, and the workflow script checks the body it receives against the same schema. The request body is `schemas/insights-refresh-request.schema.json`. Set it as a GitHub Actions secret named `INSIGHTS_REFRESH_SECRET`; the deploy workflow copies it to the Worker secret of the same name on its next run. Do not put the value in the repo.

If the run fails or runs past its time limit, a second job reads the live report once more. It sends mail to tells@blowhorn.ai when that read is still over 24 hours old, the report cannot be read, or the job cannot run the read at all. The mail step uses `dawidd6/action-send-mail` with smtp.gmail.com port 465 and the GitHub secrets `MAIL_USERNAME` and `MAIL_PASSWORD`. Before it sends, the job checks that both secrets are set and fails with an Actions error naming `MAIL_USERNAME` and `MAIL_PASSWORD` when one is missing. A failed run whose report is already fresh does not send mail.

The later schedule, 21:41 UTC, is the fallback for a dropped morning run. A scheduled run that GitHub never starts does not count as a failure, so the mail step does not run. If the morning run is dropped, the evening run still refreshes a stale report and mails only if that run fails while the data is stale. If GitHub drops both runs, or turns scheduled workflows off after 60 days without activity (see Deploy), nothing runs and no mail is sent.

Check by hand, without refreshing, or refresh when you set the secret:

```bash
pnpm check:insights                                               # the live site, exit 1 when stale
node scripts/check-insights-freshness.mjs --max-age-hours 8       # a tighter limit
node scripts/check-insights-freshness.mjs --origin http://127.0.0.1:8787   # a local "pnpm dev"
node scripts/check-insights-freshness.mjs --refresh               # republish when stale; needs INSIGHTS_REFRESH_SECRET
```

When a refresh cannot bring the report forward, look for the logged error (`wrangler tail`), then at the scheduled invocations of the `blowhorn-tells` Worker in the Cloudflare dashboard, then at the budget mode above.

### Shared results

Nothing is shared by default. **Share this report** on the result page is the only thing that stores a result for sharing, and each share is a separate press. It posts the same readings the page sent for scoring; the Worker scores them again (`POST /api/share`, `src/share.js`) and stores one allow-listed copy in the D1 table `shared_reports` (`migrations/0003_shared_reports.sql`): the verdict, the score, each check's status and the id of the worst reason that fired, and the schema and catalog versions. Check results are kept, so the copy can say that the address looks like a VPN, proxy, Tor, hosting, abuse-flagged or spam-listed address, or that the time zone or language region differs from the IP location. A sharer cannot delete a link before its 30 days end. It is not the full report with fields removed. The IP address, headers, WebRTC candidates and addresses, history length, extension probe results, fingerprint hashes, GPU vendor and renderer and font lists never reach the stored copy or the page, and every sentence on the page comes from a fixed table.

The copy is stored under a random 128-bit id and shown at `/s/<id>`. It expires 30 days after the share. After that the link answers exactly as an unknown link does (a 404 with no result), the row is deleted when the link is opened, and the hourly job deletes the rest. An insights refresh does that share prune too when a rebuild is due. A deleted copy stays restorable by the site owner for up to 7 more days (Cloudflare D1 Time Travel, always on). Every answer for `/s/` carries `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` and a matching robots meta tag, and is not cacheable. There is no listing and no sitemap. A shared link costs three D1 writes, is counted in the same ledger as the reports catalog (`ledger.shares`, one point read per request), and stops at 200 a day or when the budget mode is `count` or `off`, so sharing stays inside the free allowance. It uses no binding beyond the existing D1 `REPORTS`. The next-step links and the two share counters are a later slice.

Storage is off until the bindings exist. To turn it on (an account owner does this once):

```sh
wrangler d1 create blowhorn-tells-reports
wrangler r2 bucket create blowhorn-tells-raw
wrangler r2 bucket lifecycle add blowhorn-tells-raw expire-91d --expire-days 91
wrangler d1 migrations apply blowhorn-tells-reports --remote
```

Then add to `wrangler.json`: a `d1_databases` entry (`binding: "REPORTS"`, the database name and the id that `d1 create` printed) and an `r2_buckets` entry (`binding: "RAW"`, `bucket_name: "blowhorn-tells-raw"`). Turn on Cloudflare usage notifications at 50% and 80% of each allowance. Check the real usage against the ledger on the first of each month. These notifications warn; the ledger is what prevents a fee.

After that first setup, the deploy workflow applies migrations itself. Before each deploy, `scripts/apply-d1-migrations.mjs` lists the pending ones and applies them only if their names are in `EXPECTED_PENDING`. It then lists again and fails unless none is left. A pull request that adds a migration adds its file name there. Any unexpected migration or failed list or apply stops the job before the deploy.

The page footer says the same thing. If any of this changes, update the footer and this section in the same change.

## Develop

Node 24 and corepack.

```bash
make setup   # corepack enable && pnpm install --frozen-lockfile
make dev     # wrangler dev
make test    # syntax check, unit tests, Worker end-to-end tests
```

Service Worker checks need a secure context; `localhost` counts as one in current browsers.

`src/worker.js` is the Worker's main module, and workerd accepts only handlers (functions or handler objects) as its exports. Put shared constants in their own module, as `src/schema-version.js` holds `SCHEMA_VERSION`; a constant exported from `src/worker.js` stops `wrangler dev` from starting. The other tests and the end-to-end server import `src/worker.js` in Node, which allows any export, so `tests/wrangler-dev.test.js` starts the Worker from `wrangler.json` under local workerd and calls `GET /api/ping`.

`pnpm contrast` prints the WCAG contrast of the pass, warn and fail colours on every surface, in the dark and light themes and inside the dispatch card. `tests/contrast.test.js` holds them to AA (4.5:1 for text, 3:1 for icons and borders), and `tests/e2e/checks-layout.spec.js` measures the rendered verdict, status words, icons, links and dispatch card in both themes. In the light theme, warn text and icons use `--warn-ink`; `--warn` is for borders and the gauge only.

### Local server

`pnpm serve:local` (`scripts/local-server.mjs`) serves the real Worker and `public/` from this checkout with no network: IP lookups are off (`IP_INTEL_PROVIDER` is `none`), no report is stored (`/api/insights` answers `enabled: false`), and the shared `cards.css` link is rewritten to an empty stylesheet the server answers itself. The end-to-end suite starts it through `playwright.config.js`, with `--keep-cards-url` so the tests that route the blowhorn.ai stylesheet themselves still can.

```bash
node scripts/local-server.mjs --host 127.0.0.1 --port 8788
node scripts/local-server.mjs --port 8443 --cert cert.pem --key key.pem   # HTTPS, under whatever name the certificate and the caller's host mapping give it
```

`E2E_PORT` sets the default port. `--cert` and `--key` go together. The server prints its origin on start and exits 2 on a bad flag.

The card variants (`card-paper`, `card-dispatch`, `card-stamp`, `card-field`, `card-plain`) come from the shared stylesheet at `https://blowhorn.ai/assets/brand/cards.css`, which `public/index.html` links rather than copies. The dispatch card is near-black in both themes, so `public/styles.css` gives it the dark token set. The end-to-end tests stub that stylesheet so they never depend on the network.

No two cards that sit next to each other share a variant. The result page's detail panels sit in a grid, one column and two above 900px. Their variants follow the markup order on a four-step cycle (stamp, field, plain, dispatch); adding or moving a panel means re-dealing the cycle from that point. `tests/e2e/card-neighbours.spec.js` checks the rendered layout of `/`, `/compare/`, `/methodology/` and the `/checks/` and `/agents/` pages at 320, 820 and 1280px in both themes. The e2e test server (`scripts/local-server.mjs`) serves `dir/` as `dir/index.html`, as Workers Assets does. Doc pages with five sections or fewer use each variant once. No card, panel, row, callout or quote draws a stripe on one edge; `tests/e2e/no-edge-stripes.spec.js` checks the computed styles of every card, panel, row, callout, quote and item element on `/`, `/compare/`, `/methodology/`, `/agents/`, `/checks/` and every `/checks/<name>/` page, in both themes. A code block on a doc page is one surface: `pre code` drops the inline code chip that the shared `cards.css` gives every `code` in a card, and a paragraph after a block keeps a 1em gap. `tests/e2e/doc-code-blocks.spec.js` checks both on every doc page, with the shared chip rule served in place of the empty stub.

## Known-good corpus

`tests/e2e/fixtures/captures/` holds real reports from privacy-hardened browsers and stock automation tools. `tests/e2e/known-good-browsers.spec.js` posts each one to `/api/report` again. A `human` capture must stay `likely_human` with none of `disallowedKnownGoodReasonIds`, and an `automation` capture must come out `likely_bot`, unless its manifest entry sets `expectedClassification` (`suspicious` or `likely_human`, from `--expected`). That records a tool Tells does not catch yet and pins today's verdict, so the test fails once a check starts catching it. The synthetic reports in `tests/e2e/fixtures/known-good-browsers.js` stay alongside them.

To add one, run the checks in that browser, press Download JSON, then:

```bash
node scripts/capture-fixture.mjs report.json --id brave-1-73-macos-15 --kind human \
  --browser Brave --browser-version 1.73 --os macOS --os-version 15.1 \
  --privacy "Shields: block fingerprinting (strict)"
```

The script keeps only the headers a browser sends by itself and drops the rest, such as Cloudflare and proxy headers, cookies, origin and referer. From the readings it removes the history length, the extension probe results, the WebRTC candidates and addresses along with the Worker's comparison to the request IP, the page referrer, and the query and fragment of the page URL. Each fingerprint surface keeps only whether it worked (`supported` and any error). Hashes, the GPU vendor and renderer, font lists and the other values go. `fingerprints.stability` stays as it is, since it holds only counts and classes. A capture from a privacy browser (one with privacy settings listed) must also show at least one randomized or blocked surface and no context mismatch. It also removes the consistency keys the Worker adds. The Worker derives the header-based ones again from the kept headers, but the IP-based timezone check is lost. The script writes `captures/<id>.json` and an entry in `captures/manifest.json` (`schemas/fixture-manifest.schema.json`) that names everything it dropped. `tests/capture-fixture.test.js` fails if a fixture is missing from the manifest or still holds anything the script would remove.

## Deploy

Once a day, at 08:23 UTC, `.github/workflows/deploy.yml` deploys the Worker from `master`, so a merged change reaches the site within a day and does not wait for a release. A merge by itself deploys nothing. The run first repeats the checks (`pnpm check`, `pnpm test` and `pnpm test:e2e`) and applies the expected D1 migrations (see Shared results), and deploys nothing if either fails; the site then keeps the last deployed Worker until a later run passes. Publishing a GitHub release does not deploy by itself; it only publishes the `blowhorn-tells` package, and the release steps then run this workflow on the release tag (see Release). Between releases the site can be newer than the package. GitHub may start a scheduled run late, and turns scheduled workflows off in a public repository after 60 days without activity; re-enable the workflow under Actions if that happens. To deploy sooner, a maintainer can run the workflow by hand from the Actions tab (Deploy to Cloudflare Workers > Run workflow), which deploys the branch or tag it is run on. The workflow deploys only when the repository has `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets. Without them the workflow says so and deploys nothing. The Worker serves the `tells.blowhorn.ai` custom domain (`wrangler.json`).

The tracker-blocking cookie test needs the same Worker on a second site, a different registrable domain, because any `*.blowhorn.ai` host is the same site. To turn it on, add that host as another custom domain in `wrangler.json`, map `https://tells.blowhorn.ai` to its origin in `PROBE_ORIGINS` (`public/tracker-blocking.js`), and update the footer and the Privacy section.

On Cloudflare the client address always comes from `cf-connecting-ip`. Behind another proxy, set `TRUST_FORWARDED_CLIENT_IP_HEADERS=true` and `TRUSTED_PROXY_HOPS` to the number of proxies you run (default 1). The Worker then reads `X-Forwarded-For` from the right, so a client cannot choose its own rate-limit key.

## Release

To cut a release, follow [`.agents/skills/cut-release/SKILL.md`](.agents/skills/cut-release/SKILL.md) (the `cut-release` skill in Claude Code). It covers the checks, the version, the publish, the Worker deploy, checking the live site and rolling back. This section explains the machinery behind it.

Release Drafter keeps a draft `v<semver>` release on `master`. Publishing it runs `.github/workflows/publish-blowhorn-tells.yml`, which checks out that release tag, sets the package version from it (`v0.3.12` publishes `0.3.12`; a semver prerelease such as `v0.4.0-rc.1`, or a GitHub release marked prerelease, goes to the `next` dist-tag), runs `pnpm check` and `pnpm test`, and runs `npm publish --provenance --access public`. If npm already has that version, the run skips the publish and still succeeds. A tag that is not `v` plus semver fails the run before anything is published (`scripts/release-version.mjs`). The `version` in `package.json` tracks the latest tag but the tag wins at publish time. Publishing does not deploy the site: whoever cuts the release then deploys that version by running the deploy workflow on its tag (`gh workflow run deploy.yml --ref v0.3.12`), and the daily deploy from `master` carries on from there (see Deploy).

The workflow authenticates with npm trusted publishing (OIDC), so there is no npm token in the repo or its secrets. npm offers the trusted publisher setting only once a package exists, so the first publish was done by hand: `blowhorn-tells` is on the public npm registry, and that first cut went out as 0.3.11, built from commit `baf90de` because `package.json` had not been bumped. Until trusted publishing is set up, a release run fails at `npm publish`. A maintainer still needs to:

1. On npmjs.com open Packages > blowhorn-tells > Settings > Trusted publishing and add GitHub Actions with organization `blowhorn-ai`, repository `tells`, workflow filename `publish-blowhorn-tells.yml`, and no environment. Allow `npm publish` (new configurations only allow `npm stage publish` unless you tick it). A new configuration expires unless a publish uses it within 2 days, so add it shortly before the next release, or delete and re-add it if it lapses.
2. Optionally set the package's publishing access to require 2FA and disallow tokens, so only the workflow can publish.

The Homebrew tap does not need a token from this repo. Its own workflow polls the public npm registry and rewrites `Formula/tells.rb` with `scripts/render-homebrew-formula.mjs`. The tap's files, including that workflow, start in [`packaging/homebrew-tap/`](packaging/homebrew-tap/); its README has the steps to create `blowhorn-ai/homebrew-tap` from them.

## IP intelligence providers

The default provider is `ipapi.is`, called from the Worker. Since 1 September 2026 ipapi.is answers a request without a key with the address's owner and location only, and no detection flags. Tells then reports the VPN / proxy / Tor check as not run and lists `ip_intelligence` under `verdict.coverage.unchecked`; it never reads a missing flag as clean. A free ipapi.is account returns the flags; set its key as a Worker secret:

```bash
pnpm wrangler secret put IPAPI_IS_KEY
```

An answer that reports an error, including an ipinfo or IPQualityScore answer to a wrong token or key, or an ipinfo or IPQualityScore answer missing a flag Tells scores, is a failed lookup: the check shows as not available and `ip_intelligence` is listed as unchecked.

| `IP_INTEL_PROVIDER` | Secret | Notes |
|---|---|---|
| `ipapi` | `IPAPI_IS_KEY` for flags | Default. With a key returns `is_datacenter`, `is_proxy`, `is_vpn`, `is_tor`, `is_abuser`; without one, no flags |
| `ipinfo` | `IPINFO_TOKEN` | IPinfo privacy endpoint |
| `ipqs` | `IPQUALITYSCORE_KEY` | IPQualityScore proxy and VPN API |
| `none` | none | No external IP intelligence |

## License

Apache-2.0. See [LICENSE](LICENSE).
