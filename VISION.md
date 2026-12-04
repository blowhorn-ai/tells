# Vision

`tells` exists so that anyone can see, for free, what a website's bot detection can read from their browser, explained in plain words (#1).
It serves people checking their own browser, engineers who point Playwright, Puppeteer, Selenium or an extension script at it, and Blowhorn's release gate for new tells (#1, #3, #9, #67).
It owns one thing: an honest, explained verdict on what a browser gives away, one run at a time and in aggregate on the Insights page (#110).

## The server decides from evidence it can check

The page collects the readings and the Worker scores them, and a client cannot choose its own rate-limit key (#1, #4, #68).
A status, score, class or count the page claims is never a verdict input, because the Worker derives each one again from the raw readings (#23, #38, #40, #46, #128).
Missing or malformed evidence is its own scored reason and never a quiet pass, and a check that could not run is listed as unchecked, not clean (#23, #38, #127).
The verdict names the rule that decided it: the score, the high-severity cap or a decisive automation marker (#125).
The page and the Worker share one scoring module, and collectors import shared helpers instead of copying them (#23, #38, #69).

## A false alarm is a bug, and doubt costs nothing

A placeholder or missing reading shows as not available, inconclusive evidence such as a run with no input scores 0 points, and a probe that finds nothing is not proof of absence (#13, #84, #137).
Privacy protection and everyday extensions are not bot tells, so a randomized fingerprint scores 0 points because privacy browsers randomize too, and a password manager or content blocker is shown but never moves the verdict (#46, #137, #138).
Blocking trackers is a privacy choice too, so a blocked tracker is reported as info and never costs points (#145).
Reasons that measure the same fact share a cap, so one cause cannot dominate the score (#126).
A new check ships warn-only and capped until real human runs calibrate it, and a weight or threshold changes only with the calibration table attached (#23, #40, #130).
A false alarm on a real browser is fixed at its root with a regression test, as with worker `webdriver`, timezone aliases, no-input runs and touch input on phones (#13, #84, #87, #128).
The verdict words never contradict the evidence, so one high-severity finding caps the verdict at suspicious (#84).
A bot verdict for an automated browser is the tool working, not a defect (#9, #67).
Redacted reports from stock Playwright, Puppeteer and Selenium are kept as fixtures, and a test fails if Tells stops catching them (#142).

## Only an allow-listed record stays, and the visitor can say no

Tells is not a "nothing leaves your browser" checker, and it says so: the page posts its readings to the Worker, which keeps no request logs (#2).
By default the Worker keeps one redacted record per run for at most 90 days, and never the IP, headers, WebRTC addresses, fingerprint values, page address, referrer or the extensions the page found (#109, #138).
A visitor opts out from the footer, the page address or the CLI, and turning the footer setting off deletes the stored row of the run already posted (#109).
Storage stays inside half of a free allowance, an unreadable budget writes nothing, and a test fails on any new storage binding (#109).
The footer names every outside service that sees the visit, and it changes with the README privacy section in the same change as the behavior they describe (#2, #6, #8).
The interaction and stability checks send counts, classes and booleans, not raw events or timestamps (#40, #46).
Anything published from a real browser keeps only the fields the verdict reads, because hashes, GPU strings and font lists are stable per-device identifiers (#45).
No check asks a visitor for real personal data, and comparing two reports happens in the browser and posts nothing (#8, #9, #51).
Tests, fixtures and pipeline runs never log a real IP or location (#67, #71, #93).

## The contract is versioned and does not drift

Success bodies carry `schema_version`, the schemas carry versioned `$id`s, and the methodology page says when two scores can be compared (#13, #50, #68).
The open check catalog lists every row and every scored reason with the release that last changed it, the `/checks/` pages are generated from it, and tests fail when the Worker scores a reason it does not list or a page drifts (#30, #52, #53, #59).
Harnesses read one stable path, an old path is deprecated before it is removed, and the CLI prints only the published JSON body on stdout with documented exit codes (#41, #42, #67).
A bug that slipped past the tests gets a guard that fails when the bug comes back (#92).
Releases publish without a stored token and never republish or downgrade a version (#88, #93).

## Plain words first, raw values on request

The result leads with a word, then the score as N / 100, then what was flagged (#30).
Each check row says in plain language what Tells saw, and raw values and API names stay in the expanded details (#7, #30).
Status reads from symbol and shape as well as colour, at WCAG AA in both themes, and a contrast test holds each card's text on its own fill (#7, #30, #148).
Every check has a page that says what it reads and how its result is decided, and the methodology invites a visitor to change a score or add a check (#10, #59, #129).
Claims about other platforms are labelled vendor, reported or inference, and gaps are named rather than smoothed over, as when the extensions panel says what a page cannot see (#10, #137).
Insights cards carry their sample size and window and say they are a sample of visitors, and a burst day cannot move a card (#110, #131).
The Insights tell cards count only reasons that score points, so a 0-point privacy reason never shows up there as a tell (#147).
Pages fit a phone screen without sideways scrolling (#6, #7, #10).

## A Blowhorn product, built like one

Tells wears the Blowhorn design system, voice, lockup and footer, keeps its header nav to its own pages, and links the shared card styles and Major Blowhorn art instead of keeping its own copy (#2, #6, #30, #32, #140).
No card, panel or callout draws a one-edge stripe, and neighbouring cards never share a variant (#24, #30).
Support and source routes point at Blowhorn, not at Layer5 or Meshery, and a test holds the source links on `blowhorn-ai/tells` (#17, #28, #58, #63).

## Scope

Findings describe this browser, this network and this moment, and a report is not a verdict about a person, a product or another website's defences (#9).
Tells is not a fingerprint database: no stored report or published fixture keeps a per-device identifier, and the extension probe list stays a short capped allow-list, never a store crawl or another site's detector list (#45, #109, #137).
The check catalog is documentation, not a field on `/api/report`, and CI stays one workflow (#52, #68, #71).
Blowhorn's desktop diagnostics and internal detector runner are out of scope, and Tells owes them only a stable read path (#41, #42, #67).
Every commit carries a DCO sign-off, and unsigned work is replayed signed rather than merged as is (#23).

A change aligns when it makes a verdict more honest or better explained, fixes a false alarm on a real browser at its root, catches a new automation or spoofing tell from evidence the Worker derives, sends or keeps less about the visitor, or tightens the published contract with a test that holds it.
A change should be resisted when it trusts a value the page claims, scores doubt, privacy protection or an everyday extension as a bot tell, keeps a field outside the redacted record or ignores an opt-out, adds an outside service the footer does not name, changes scoring without calibration, changes a published shape without a version, copies shared Blowhorn code or assets, or turns a report into a verdict about a person or a product.
