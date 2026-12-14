# Vision

`Blowhorn Tells` exists so that anyone can see what a website can learn about their browser, and whether that browser reads as a person or a bot.
It serves people curious about their own browser, developers testing an automation script, extension or harness, and Blowhorn itself, which checks its own tells before each release.
It turns one visit, or one scripted run, into a scored report that explains every point, and tells the visitor how identifiable their browser, computer and software are.
It owns exactly one thing: an open, explainable verdict on how automated a browser session looks.

## Every verdict explains itself

Every point in the score comes from a named reason with a severity, and the verdict names the rule that classified it.
A few automation markers are decisive on their own; correlated reasons are capped so one cause cannot dominate the score.
A check that could not run is reported as unchecked, never as clean, and the evidence coverage travels with every verdict.
Inconclusive evidence costs nothing: a run with no input reads as no input, not as automated input.
Scoring happens on the server, and every number names the methodology and catalog version it belongs to.
A score, class or count the page claims is never a verdict input: the Worker derives each one again from the readings.
A new check stays warn-only until real human runs calibrate it, and a weight or threshold changes only with that calibration attached.

## Privacy is a setting, never a penalty, and never naive

Privacy settings are not bot signals: tracker blocking, Do Not Track and fingerprint randomization score zero.
They are still part of a fingerprint, and Tells says how much each adds to the browser's uniqueness.
Tells tells a visitor whether their browser and computer are unique enough to be recognized as they move between sites, and whether Tells itself recognizes them from an earlier visit; it uses that recognition only to show the visitor, never to follow or profile them.
Tells says plainly what leaves the browser - the readings go to the server to be scored, and the IP address alone goes to one IP-intelligence provider - and the page footer and README change in the same change that alters it.
Collected reports are redacted, the visitor's opt-out also removes the run already posted, rows are pruned after 90 days, and only aggregates are kept.
The insights reports are how Tells shares what it learns; the underlying dataset is not published on its own.

## Open, testable and cheap to run

The check catalog, the report and check schemas and the methodology are public and versioned, so a harness reads the same JSON a person sees, behind the same gate.
Anyone may propose a scoring change or a new check, and the contributing guide names the files and tests each needs.
Agents and harnesses get worked examples of how to call Tells and read its answer.
A person can baseline their browser, keep their own history of reports, and track which signals they stop or start sending over time.
A false alarm is fixed at the check, against captured fixtures of real browsers and real automation tools, never by tuning a threshold until a complaint goes away.
A captured stock automation tool must stay caught, and a tool Tells does not catch yet keeps a capture of today's verdict, so the gap stays visible.
The CLI prints the JSON body alone on stdout, with documented exit codes, so a harness can read it.
It runs as one Cloudflare Worker within free allowances, and never pays to keep collecting: a fail-closed budget ledger tightens, samples and finally stops collection before it costs money, and routes are rate-limited at the edge.

## Its place in Blowhorn

Tells is Blowhorn's honest mirror: it scores Blowhorn's own remote-control tells with the same rules it applies to everyone else, so Blowhorn stays on the safe side of what platforms read.
Blowhorn publishes its own results, check by check, as proof and data that it avoids these tells; no check is kept private to spare it.
Where Tells can see the Blowhorn extension, it scores it exactly as it scores any other extension of its class.
It is also the top of Blowhorn's funnel, for both use and sales.
Each check explains what it reads, and how Blowhorn overcomes it or avoids the tell, drawing on the lessons recorded in the Field Manual.
Its insights report aims to be intriguing, informative and confidence-inspiring, so a visitor leaves understanding their own browser and trusting how Blowhorn behaves.
A visitor may be asked for an email address before reading the full JSON report or comparing two reports, and a scripted run - the API, the CLI or a harness - meets the same gate, since it reads the same report.

## Scope

Site owners may run Tells scoring on their own visitors; that is the site owner's own data stream, and Tells holds none of it.
Tells is not a visitor tracker: it tells a visitor how trackable they are without tracking them.
It does not profile a visitor across sites, sell what it collects, or hide a check because Blowhorn would fail it.

A change aligns when it makes a verdict more accurate, more explained or more reproducible, adds a check others can read and challenge, shows a visitor more about how identifiable they are, or makes what leaves the browser clearer.
A change should be resisted when it penalizes privacy, hides how a number was reached, reports an unrun check as clean, collects more than a report needs, or would cost money to keep running.
