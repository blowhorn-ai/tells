# Threat model: what the insights can and cannot support

The Tells site scores a report in the visitor's browser and posts it to the server. The insights
pages aggregate those stored reports. This file says who can attack those numbers, how, what is in
place against it, and what the figures should and should not be read as.

## What an attacker can do

- **Omit or craft signals.** The behavior, interaction and stability scores start in the client, so
  a bot can post a report that leaves out what would give it away. The server re-derives every
  score it can from the posted evidence (behavior events, interaction checks, stability samples)
  rather than trusting the client's verdict, and every verdict carries `classification_rule` and a
  `coverage` field saying which checks ran and which could not. A check that can never
  run on this zone (the Managed bot score and TLS fingerprint, which need Cloudflare
  Bot Management) is not counted or listed as not run.
- **Replay or flood.** Submissions are unauthenticated. One actor can post many reports, by hand or
  by script, to move an aggregate card (a reason's share, a browser cohort's flagged rate).
- **Poison slowly.** A patient actor can add crafted reports at a rate that looks like growth.

## What is in place

- **Server re-derivation.** Scores that the server can check are recomputed server-side; the posted
  verdict is never taken at face value where the evidence exists to check it.
- **Redaction.** Stored reports carry no IP address, headers, fingerprint values or page address.
  That is a privacy decision and it also means there is no per-source identity to rate-limit on.
- **Volume cap (#123).** Aggregates are built per day. One day counts at most a fixed multiple of a
  typical day (`BURST_MULTIPLE` times the typical daily count, never less than `DAY_FLOOR` runs, in
  `src/insights.js`). A day over the cap is scaled down across every dimension at once, so a flood
  cannot move a card, and the payload's `capped_days` names the day, the observed count and the
  counted count. The insights page shows that note when it happens.
- **Extension totals (#207).** The extensions card reads daily totals keyed by product ids from the
  two extension catalogs, never by visitor text, so a crafted report cannot add a key. It can still
  raise a count, so the volume cap above applies to those totals too, and a product is shown only from 5 runs
  in the window. A product that any week found in 1 to 4 runs is left out of the by-week view, so the window total
  minus the shown weeks does not give that count. One run counts at most five products (`EXTENSION_MAX_PRODUCTS`), which
  limits the D1 writes a crafted report can cause. Runs are not people, and one visitor can make five. Detection is partial and a hit
  from a page marker can be left by a script: the card is a sample, not an inventory.
- **Labels.** Every claim carries its sample size, its window and "This is a sample of visitors,
  not the whole web."

## Deliberately not done

- **No per-source key.** A durable per-source cap needs a key stored with each report. By decision
  of the project owner the collected data keeps no identifier, so there is no per-source cap, only
  the per-day volume cap above.
- **No rescoring.** Stored reports keep the verdict they were given when they were scored.

## What remains true

- A slow trickle below the volume cap is indistinguishable from organic growth and can still move
  the numbers. Treat small-window shares as directional, not precise.
- A single day with no history behind it has no baseline, so the cap binds only once a typical day
  exists.
- The sample is self-selected visitors of one site. Nothing here generalizes to the web.
