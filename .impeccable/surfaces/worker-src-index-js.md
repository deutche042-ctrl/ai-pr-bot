---
version: 1
slug: "worker-src-index-js"
primary_target: "worker/src/index.js"
related_targets: []
---

# Admin dashboard surface brief

Mode: Operate

Audience: the repository owner operating the AI PR reviewer from a desktop browser.

Job: confirm the live model connection, update provider settings and the API key, understand review policy, and inspect recent review jobs.

Primary action: save runtime settings. Secondary action: test the current model connection.

## Direction contract

THESIS: An operator's maintenance ledger, not a generic card dashboard. One vertical settings sheet owns the page, with a narrow status rail carrying live health and recent runs.

OWN-WORLD: Warm paper ground, dark ink, forest primary, copper warning accent, hairline rules, compact system sans, and monospace only for identifiers and endpoints. Controls share one restrained vocabulary and state set.

STORY: The operator signs in, immediately sees whether the Worker and model are healthy, edits the live configuration in place, tests it, and leaves with a clear success or error result.

FIRST VIEWPORT: A compact top bar carries the product name, Worker status, and logout. The main sheet begins with "Model runtime" and a single-column provider form; status and recent jobs sit in a right rail on desktop and stack below on mobile.

FORM: code-led; precisely specified operations surface; seed: none (unavailable).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
