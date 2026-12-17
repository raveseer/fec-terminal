# FEC Terminal — Code Review & Holistic Roadmap

_Review date: June 18, 2026 · against v4.0.0_

This covers (1) what changed in this pass, (2) an architecture assessment, and (3) a
prioritized roadmap toward a holistic FEC‑finance tool. It is written to be read top‑to‑bottom
by whoever maintains the app next.

---

## 1. What changed in this pass

### Backend AI‑summary storage (durable + addressable)
AI narratives were already cached, but only in the generic key/value `cache` table under a
prompt‑hash key with a 30‑day TTL — not queryable by entity, not surfaced anywhere, and with
no way to bust a single stale summary. Added a dedicated store:

- New SQLite table `ai_summary` (`server/db.js`): keyed by `kind:entity_id:model`, carrying
  `prompt_hash`, `payload` JSON, and `created_at` / `updated_at`. CRUD helpers
  `aiSummaryGet/Save/Delete/Count/Clear`, with an in‑memory fallback when `node:sqlite` is
  unavailable.
- New server helper `ollamaSummary({ kind, entityId, prompt, forceRefresh })` replaces
  `ollamaChatCached` across all four LLM endpoints (`/api/analyze`, `/api/analyze-donor`,
  `/api/ai/spending`, `/api/tn/profile`). It returns the stored narrative when the entity,
  model, **and** underlying data (prompt hash) all match; regenerates when the data changes or
  `forceRefresh` is set. Responses now include `analysisAt` (timestamp) alongside
  `analysisCached`.

Why this design: keying by entity makes summaries inspectable and individually refreshable,
while the prompt‑hash check preserves the old guarantee that stale narratives can't survive new
underlying data.

### Force‑refresh buttons + "cached X ago" across the UI
Every AI block now renders a shared `<AiMeta>` header — model name, a `cached <relative time>`
label (using the existing `timeAgo`), and a `↺ Refresh` button that re‑requests with
`forceRefresh: true`. Wired into all six AI surfaces: overall donor analysis, per‑donor profile,
spending analysis, per‑recipient spending profile, outside‑spender profile, and the TN entity
profile.

### PDF export — fixed
The old path opened a popup (`window.open("", "_blank")`), wrote HTML into it, and relied on an
inline `window.onload → window.print()`. It silently no‑opped whenever a popup blocker was
active, and the `onload`‑after‑`document.write` trigger is unreliable. Replaced with
`printDocument(html)`, which renders into a **hidden iframe** and calls
`iframe.contentWindow.print()` directly, with layered fallbacks so the print dialog always
fires, plus cleanup on `afterprint`. A panned/zoomed district map is now reset to its default
view before capture so the PDF isn't a cropped close‑up.

### Look/feel + button‑name harmonization
- Canonical labels everywhere: **Pull records** (primary fetch on all tabs), **Export CSV (n)**,
  **Export PDF**, **↺ Refresh**, and **Donors ▸ / Close ▾** for inline drill‑downs.
- Money Race summary gained an **Export PDF** (standings + map) to match the donor ledger.
- The Field gained **Export CSV**; TN gained **Export PDF**, a **↺ Refresh** button, and a
  `cached X ago` label — bringing both tabs to parity with Money Race's status‑bar pattern.
- TN money sub‑tabs (Received / Top Donors / By Employer / Gave / Spent / Trend) now use the
  app‑wide `.fec-tab` styling instead of bespoke inline styles.
- A shared `reportShell()` + `escHtml()` give every tab's PDF the same typography and
  HTML‑escaping (important: FEC/TN data is third‑party input).

### Admin
`/api/admin/status` now reports stored AI‑summary and TN‑report counts; new
`/api/admin/clear-ai` endpoint and an Admin **🗑 Clear AI Summaries** button (with a confirm)
let you wipe narratives without nuking the whole data cache.

**To deploy:** rebuild so the bundle in `dist/` reflects the source — `docker compose up -d
--build` (the image's build stage runs `npm run build`), or `npm run build` locally. `npm run
dev` hot‑reloads during development.

---

## 2. Architecture assessment

**Strengths.** The server is a clean, well‑commented allowlisted proxy with sensible per‑type
cache TTLs, per‑IP rate limiting, graceful LLM‑down degradation (deterministic aggregates still
return), and a CSV formula‑injection guard. The deterministic‑aggregates‑then‑narrative split
for AI is the right pattern — numbers are computed in code, the model only writes prose over
them. SQLite via the built‑in `node:sqlite` keeps the dependency surface tiny.

**The main structural risk: `src/App.jsx` is ~3,900 lines in one file.** Everything —
`DonorLedger`, `TnPanel`, `DistrictMap`, `AdminPanel`, the main `App`, all helpers and the
entire CSS string — lives together. It works, but it raises the cost and risk of every change
(line numbers move constantly; related logic is far apart). The highest‑leverage refactor is to
split into modules without changing behavior:

```
src/
  App.jsx            (shell, nav, shared state)
  components/        DonorLedger, TnPanel, DistrictMap, AdminPanel, AiMeta, OrgIntel
  lib/               format.js (fmtUSD…), csv.js, print.js (printDocument/reportShell), api.js
  styles.js          the css string
```

This is mechanical and testable. Doing it before the next feature push will pay for itself.

**Other observations.**
- No automated tests. A few unit tests around the pure helpers (`aggregateDonors`, the
  conduit/dedup logic, `classifySector`, CSV escaping) would lock in the trickiest behavior.
- The client keeps its own in‑memory `LEDGER_CACHE` / `SPEND_CACHE` Maps on top of the server
  cache. Fine, but worth a comment on intended lifetime (they reset on reload).
- `TTL.ai` in `server/index.js` is now unused (the dedicated store supersedes it) — harmless,
  but can be removed.
- `dist/assets/` has ~22 stale hashed bundles accumulated from past builds. Clearing it before a
  build keeps the image lean.

---

## 3. Holistic FEC‑finance roadmap

Ordered roughly by value‑to‑effort.

**A. Time‑series & filing‑to‑filing deltas (high value).** The richest FEC story is change over
time. You already pull `candidate/{id}/totals`; add a periodic‑totals view
(`/candidate/{id}/totals/` by period, or the filings endpoint) so a candidate's quarter‑over‑
quarter receipts, burn rate, and cash‑on‑hand trend render as a sparkline next to each race row.
This turns a snapshot into a trajectory.

**B. Head‑to‑head + historical context.** In a race, compute and show each candidate's share of
total receipts, in‑state %, small‑dollar %, and burn rate side‑by‑side. Add prior‑cycle totals
for the same seat so "is this a lot?" has an answer.

**C. Independent expenditures as a first‑class view (Schedule E).** You fetch Schedule E for the
outside‑money panel; promote it. Aggregate IE by committee and by support/oppose at the race
level — outside money often dwarfs the candidate's own committee and is the real story in
competitive seats.

**D. Scheduled refresh + alerts (you already have the harness).** A nightly job that refreshes
the watched races and flags material changes ("Candidate X reported a new quarter: +$420k,
cash‑on‑hand now $1.1M") would make this a monitoring tool, not just a lookup. Pairs naturally
with the new addressable cache (diff today's pull against the stored one).

**E. Committee network / money‑flow graph.** You already resolve who funds a committee and who
it funds (the PAC cross‑reference). Persisting those edges enables a small graph view —
PAC → candidate → vendor — which is where pass‑through and coordination patterns become visible.

**F. Donor de‑anonymization quality.** The conduit (WinRed/ActBlue) handling and donor
roll‑ups are the app's sharpest feature. Invest there: fuzzy name+ZIP+employer clustering to
merge "JOHN SMITH" / "SMITH, JOHN J" / "John Smith" across filings, and an employer normalizer
(canonicalize "Self", "Self‑Employed", "Retired", "None"). Small wins compound across thousands
of rows.

**G. AI quality.** Now that summaries are addressable, consider (1) storing the aggregates in
the payload too, so a cached summary is fully self‑contained for the PDF; (2) a "compare these
two candidates" prompt; (3) recording the model + token/latency for each summary to spot slow or
low‑quality models.

---

## 4. Security & operational notes

- The README is candid that there's no auth — correct for LAN use. If it ever faces the
  internet, the rate limiter alone won't protect your FEC quota or Ollama; put it behind
  Tailscale or an authenticating reverse proxy. Worth restating in the UI, not just the README.
- The TN scraper depends on the TREF site's HTML/CSV export structure and a hand‑synced election
  year list (`server/tn.js`). Add a lightweight health assertion that fails loudly when the page
  shape changes, so silent breakage is caught early.
- `escHtml` now guards the PDF HTML; keep using it for any new third‑party text injected into
  generated HTML.
- Consider a `Content-Security-Policy` header on the static app — cheap defense‑in‑depth.

---

## 4b. Connections & persistence audit (July 11, 2026)

Every external feed, its cache semantics, and what persists permanently:

| Feed | Freshness mechanism | Permanent storage |
|---|---|---|
| FEC API (proxy `/api/fec/*`) | 6h TTL cache, `x-cached-at` surfaced, `_refresh=1` bypass | Schedule A/B itemized → `contributions`; Schedule E → `contributions` (kind `ie`, never in contribution sums); candidates/committees/totals/elections → `fec_candidate` / `fec_committee` / `candidate_totals` (totals keyed by coverage period = filing history) |
| FEC bulk files | 20h mtime window + `--fresh`; Admin shows FEC `Last-Modified` vs local copy ("new data available" is measured) | masters + PAC→candidate/PAC→PAC → same permanent tables; SUB_ID dedupes vs API rows |
| TN TREF scraper | 1d TTL, 5min negative-cache on bounces/zero-results, `_refresh=1` | report lists/details verbatim (`tn_report_*`), itemizations → `contributions`. **Deliberate non-ingest:** cesearch rows (would double-count the same gifts already parsed from reports) |
| Ollama narratives | prompt-hash invalidation + ↺ Refresh | `ai_summary` (addressable, permanent) |
| Web search / wiki / news | per-call, embedded in agent answers | persists inside stored ask/dossier payloads |
| Org enrichment (lobbying/nonprofit/contracts) | TTL cache only | not persisted (recomputable; low value) — accepted |
| Congress members / districts | on-disk files + admin refresh | disk |

Failure posture everywhere: loud errors surfaced in UI status, additive-only writes (a failed
refresh can never corrupt or erase stored history). Admin panel is now the single status hub:
Connections grid (FEC key, TREF, web search), bulk-source freshness table, import job + schedule,
models, system stats.

## 5. Quick wins checklist

- [ ] Split `App.jsx` into modules (no behavior change).
- [ ] Unit tests for `aggregateDonors`, dedup/conduit logic, CSV escaping.
- [ ] Remove unused `TTL.ai`; clear stale `dist/assets/` bundles.
- [ ] Add quarter‑over‑quarter sparklines to race rows (roadmap A).
- [ ] Persist nightly race snapshots → change alerts (roadmap D).

---

## 6. November 2026 pass (v4.1.0)

**Storage & web calls.** Measured on the live 1.77M-row store before/after: donor typeahead
616 ms → 9 ms, quick-find 564 → 18 ms, Donors-tab counters 1.9 s → 0.17 s (4 ms repeat),
employer lookup 4.0 s → 0.5 s; TN district GeoJSON 4.7 MB → 1.7 MB on the wire; JS bundle
473 KB → 144 KB. How: `donor_names` dimension for name search, version-aware memoization
(`PRAGMA data_version` + a write counter), one-scan employer rollups, index-covered counts,
prepared-statement cache, WAL/mmap/page-cache pragmas, compression, static caching. Upstream:
single cached FEC gateway (shared keys, cycle-aware TTLs, coalescing, stale-if-error, 429
back-off); cached TREF C&E search with 30-day retention for closed years; shared warm TREF
session (4 requests per report → 1); the TN results table no longer scrapes a report list per
row for big result sets (`/api/tn/reports?live=0`).

**Tennessee coverage.** Verified against the live TREF forms (field names in `server/tn.js`):
`%` works as a wildcard (one contains-search replaces the four-prefix fan-out — "health" 1 PAC
vs "%health" 42); a C&E search needs only a report year, not an election year; result ids are
now collected for every page (rows 51+ used to lose their id); district/party/winner filters;
all result columns; the report search and the districts endpoint; election years are read from
the live form (fixes the hand-synced list flagged in §4). New: Directory, Money search, Filings,
Federal races, Federal dollars — see README.

**Look & feel.** New token-based stylesheet in `src/styles.js` (dark + light, follows the OS,
toggle in the header), IBM Plex Sans / Sans Condensed / Mono bundled locally, sticky app bar with
navigation, Donors and Tennessee stay mounted between tab switches.

**Not done / candidates for next pass.**
- `src/App.jsx` is still one ~8,300-line file; new code went into `Tennessee.jsx`, `lib.js`,
  `styles.js`, `server/tnx.js`. The split in §2 is still the highest-leverage refactor.
- ~650 inline `style={{}}` blocks in App.jsx still carry small uppercase label styling.
- Tennessee sources not covered: Ethics Commission lobbyist registrations, county/municipal
  campaign filings (each county election commission publishes separately), the state checkbook.
- A scheduled nightly "sync current cycles" + TREF new-filing alerts would pair with §3-D.

---

## 7. November 2026, second pass (v4.2.0)

Built, in order: bulk individual-donor load; donor identity merging; donors' employers joined to
federal award recipients; affiliated-committee roll-up; Registry views protected against TREF's
500-row search cap; scheduled Tennessee check with alerts; geography (candidate and by-place);
state independent expenditures by race; the single candidate page; the Ethics Commission lobbying
roster; General Assembly members/committees/bills.

**Facts established against the live sources (worth knowing before changing this code).**
- `indivYY.zip` holds `itcont.txt` as its FIRST entry, followed by the same rows split by date.
  The importer range-requests only that entry. 2026: 1.3 GB compressed, read and filtered in
  ~2 minutes, ~1M Tennessee rows.
- The bulk indiv file is donors past $200. A committee's Schedule A on the API can be far larger
  (Marsha for Senate 2025-26: 6,239 bulk rows vs 279,135 itemized lines) because committees
  itemize small earmarked gifts too. Coverage on the Candidate page says which of the two it has.
- TREF's contribution search silently stops at 500 rows (one account: 500 rows / $57K from the
  search vs 52,890 gifts / $13.7M in its filed reports). `moneySearchAll` splits a capped search
  by report type and flags `truncated` when a slice is still capped. Expenditure searches did
  not show the cap in testing (777 independent-expenditure rows for 2026).
- Joint fundraising committees are often not linked to the candidate record; they are found from
  transfers into the principal committee.
- capitol.tn.gov quotes hrefs with single quotes; a newly seated General Assembly has no bills,
  so the member card falls back to the previous one.

**Identity rules** (`server/identity.js`): strict = same surname + given names once courtesy
titles are dropped + state; loose = same first and last name, suffix and ZIP with non-conflicting
middle initials. Applied on the Candidate page only — the Donors tab still groups by the stored
`donor_key`.

**Not built.** The Donors tab does not yet use identity merging. `App.jsx` is still one file.

## 8. Local filings (v4.3.0)

A common source does exist for part of the state: 14 county election commissions use EasyVote's
portal (`<county>countytn.easyvotecampaignfinance.com`, API `ecf-api.easyvoteapp.com`).

**Facts established against the live portal.**
- The API picks the county from the request's `Origin` header, not from the path. With no Origin
  it answers for whichever site was last served. Every call sets Origin explicitly.
- `filer/documentsearch/<customer>` returns every filer with every document; `advancedsearch/
  contributions|distributions/<customer>?minAmount=1` returns every itemized row of reports filed
  online (name, date, amount — no address or employer; expenditures carry no date).
  `documents/<id>/viewfinalredactedpdf` is the public PDF. A contribution's `DocumentFilingId`
  (minus `_Redacted`) is the document id.
- Only about a third of financial reports have structured rows (Washington: 217 of 655). The rest
  are PDFs: some generated by the portal with a text layer, some scans of handwritten paper.
- Several form revisions are in circulation (SS-1109/1133/1131/1137, 2002–2023), which is why the
  text pages are arranged by a model and then checked, not parsed by fixed positions.
- On a handwritten cover page, `gemma4:31b` read every figure correctly while `mistral-small3.2`
  invented a receipts figure. Hence two readers and the arithmetic check; a single reader is never
  trusted on a scan.
- Alpine's poppler needs `fontconfig` + a font package or rendered pages lose their printed labels.

**Design.** `server/local.js` (sync, store, routes, review) and `server/localread.js` (reading and
the checks; pure functions are unit-tested). Portal rows are replaced on each sync; rows read from a
PDF never override them — for a report that has both, the PDF only supplies address, employer,
purpose and a missing date. A person's review decisions survive re-reading.

## 9. State money out, votes, disclosures, results (v4.4.0)

`server/tnstate.js`, `server/xlsx.js`, `src/State.jsx`. Each source below was fetched and its
structure checked, Nov 2026.

| What | Source | How it is read |
|---|---|---|
| FastTrack grants | tn.gov/ecd OpenECD | dated `.xlsx` linked from the page (contracted) + HTML table (pending) |
| State contracts | Central Procurement Office "All Contracts" | Tableau view exported as CSV: `data.tn.gov/t/Public/views/CPOContractDetails/CPOContracts-ADACompliant.csv?:maxrows=0` |
| Election results | sos.tn.gov/elections/results | `YYYYMMDDAllbyPrecinct.xlsx`, wide format (RNAME1..n / PVTALLY1..n), summed to county |
| Bill votes | wapp.capitol.tn.gov BillInfo | the Votes tab text ("Representatives voting Aye were: …") |
| Disclosures of interests | conflict.app.tn.gov | form POST (a report year is required) then `view_form_8004/8005.htm`, split on `<h2>` |
| Nonprofit filings | ProPublica Nonprofit Explorer API v2 | JSON |

**Tried and not usable.**
- Searchable Checkbook (vendor payments): the Tableau workbook only exports agency-level summaries
  (`Agency.csv`, `Vendor.csv`); the payee drill-down is not reachable by URL, and the agency total
  it returned for the current fiscal year ($715M) is too small to be all payments, so nothing from
  it is shown. Contracts carry the vendor names instead, as ceilings rather than payments.
- `cached()` in tnx.js spreads its value into an object: cache objects, not bare arrays.

**Organization matching** is by `normalizeEmployerName` (suffixes dropped). It misses subsidiaries
and PACs whose name does not start with the company's (EASTMANPAC vs Eastman Chemical) and merges
unrelated organizations that share a name.

**Not built:** vendor-level state payments; county and city government spending and Comptroller
audit findings; federal earmarks; a member's full voting record across bills (votes are per bill);
state-office cost per vote; identity merging on the Donors tab; a faster model for typed pages.

## 10. Data gaps found on the live store (December 2026)

A review of what the running instance actually held, four weeks after v4.4.0.

**Facts established against the live database (worth knowing before changing this code).**
- The `cache` table's b-tree was damaged ("database disk image is malformed" on any full read). No
  other table was affected. Effects: cached responses were not being stored, the hourly sweep and
  Compact DB failed silently, and the file-copy backup carried the damage. Two candidate causes,
  neither proven: `npm test` opening the live file from the Mac (from v4.4.0 until 2026-12-16, see
  below), and `PRAGMA mmap_size` on a Docker bind mount while the bulk importer (a child process)
  wrote the same file with plain I/O — the case SQLite's documentation warns about. mmap is now off by
  default, the cache table is checked at startup and rebuilt if unreadable, and backups are
  `VACUUM INTO` snapshots that are integrity-checked before they are kept.
- Never open, copy or `VACUUM` the live file from the host: it is inconsistent without the WAL, and
  file locks do not cross between the Mac and the container. Use
  Admin → Backup DB (or `GET /api/admin/backup`) and work on that copy.
- All 61,859 stored state contribution rows said state TN with no city, ZIP or employer; they were
  written before the contributor line was parsed. Re-derived from `tn_report_detail` (kept
  verbatim), 46,490 turned out to be from other states. `TN_LEDGER_ROW_V` re-runs the derivation.
- The state ledger held three accounts — only those someone had opened.
- 13,155 portal rows ($10.7M, 392 committees) had no filer: the itemized search returns rows for
  reports that `filer/documentsearch` never lists. Anderson County lists no filers at all.
- An amended local report repeats the rows of the one it replaces, and an unpaid loan is listed
  again on every later report. Read from PDFs, the same loan comes out under varying names and dates.
- The reader read one batch and stopped; nothing restarted it. It had been idle since Nov 18 with
  about 10,500 paper reports unread. Three of four scanned pages yield no rows, and the second
  reader was being run on those too although its answer is only used when the first found rows.
  With the model server down, a report was stored as read with nothing in it.
- Local alerts only fired from the Tennessee automatic check, which is off by default; the weekly
  sync found 40 new filings without raising one.
- Ollama 0.40.21 on the host can no longer load `gemma4:31b` or `mistral-small3.2:latest` (both
  pulled before the update): "Failed to load mmproj model … wrong number of tensors; expected 1189,
  got 833". The server still lists them, so the header says the model is available while every
  narrative, Ask AI answer and PDF read fails. `gemma4:26b-a4b` (pulled Nov 18) loads. The reader
  now loads each model it needs with a one-token request before touching a report, and waits
  (re-checking every 30 minutes) instead of failing reports; the rest of the app does not check.
- Switched to installed models on 2026-12-15 (owner's choice, instead of pulling the old pair
  again). Reader: `gemma4:26b-a4b` for scans and typed pages, `qwen3.8:27b` as the second reader;
  both run on Ollama's MLX runner, while the two that fail are GGUF models with a separate image
  projector. Checked against four reports the old pair had read: a 7-page scan (6 of 6 entries
  identical), two 10-page scans (16 of 16 and 18 of 18 entries, same amounts and dates, three names
  spelled differently, totals verified, same number of rows passing every check) and a 10-page
  typed report (29 of 29). With thinking off, gemma4 read the 7-page scan in 86 s instead of 273 s
  with the same result, so `ask()` sends `think: false` to models that have thinking.
  On a 13-page handwritten report the new pair found the same 30 entries with the same amounts and
  dates but spelled 7 names differently, and the first reader misread one summary figure by 50
  cents (caught: totals left unverified). Five of those names were checked against the page by
  eye: the new pair had 3 wrong ("Jandy" for Sandy, "Corriger" for Carriger, "Tra" for Ira), the
  old pair 2 ("Pendue" for Perdue, "Phillip" for Philip), and each pair had passed one of its
  wrong spellings as checked. Handwritten names are the weak point with either pair; thinking on
  was not tested on handwriting. Narratives now use `gemma4:26b-a4b` and Ask AI `qwen3.8:27b`
  (saved settings, changeable in Admin).
- The server process died twice: 2026-12-15 03:30:57 UTC (eight minutes into the first filed-report
  load, nothing logged) and 14:01:19 UTC, when `server/run.js` had been added and recorded
  `SIGBUS` — the signal for a memory-mapped file that goes away underneath a process. Both came
  about two minutes after `npm test` was run on the Mac. `test/local.test.js` imported
  `server/tnstate.js`, which opens the database, without setting `DATA_DIR`, so each run opened the
  live file in `./data`. Locks do not cross the bind mount, so on exit the test took itself for the
  last connection and deleted the `-wal` and `-shm` files the server had open.
  **Proven:** the deletion, on the live folder and on a throwaway database. **Not proven:** that it
  caused the two stops; a throwaway writer survived the deletion for five minutes. On 2026-12-16
  the server was restarted to reopen its files; the full integrity check passed and every table
  matched the morning backup apart from rows the PDF reader had added since.
  Fixed: the test sets a throwaway folder, and under `node --test` `server/db.js` never defaults to
  `./data`. The load, which is an in-memory job, now also resumes after a restart.
- The host's `node_modules` is a Linux install: build and run through Docker
  (`docker build -t fec-terminal:verify .`, then run it against a copy of the database on another port).

**Built (2026-12-15).** Reader model picker on the Local page (`GET|POST
/api/tn/local/reader/models`); "installed, but Ollama could not run it" under the Admin model
selectors (`modelError`, `agentModelError` in `/api/ollama/health`, set by the last real failure,
cleared by the next answer); exit logging (`server/run.js`, `data/exits.log`, a `system` alert);
filed-report load that resumes after a restart, retries hourly when the state site fails, sets an
account aside after two crashes on it, and treats "no report table" as an empty account once the
next account reads properly.

**Built (2026-12-17): follow the money** (`server/flows.js`, `industry.js`, `fecfiles.js`, `filings.js`,
`src/Flows.jsx`).
- A blank PAC search on the state's site returns 287 PACs without saying it stopped; by first letter there
  are 1,702. Until then the Senate Republican Caucus, the state Democratic Party and most politicians'
  PACs were missing. `pacSearch` asks by letter once a week. Reports are read for politicians', party and
  unclear PACs; a company's or trade group's PAC is its own answer and is read when opened.
- Tracing stops at company and trade-group PACs, follows at most three PACs in a row, and uses the share of
  each donor in the same two-year cycle (or the last one before it with money in).
- FEC bulk notes: `oppexp` is replaced whole per cycle; the outside-spending file has only 24- and 48-hour
  notices, and an amendment names the filing it replaces. Platform gifts are type 24T with the campaign in
  OTHER_ID; WinRed leaves the note blank. In 2024, 18,244 of 73,487 also appear in a campaign's own report.
- A federal campaign's receipts include joint-committee transfers and bank interest, which are labelled as
  such rather than as company money.
- About 17% of state gift money is still "Not sorted": names that say nothing.

**Built (2026-12-17): page review for reading and browsing** (`src/route.js`).
- Pages had no address, so Back left the app; four of sixteen Tennessee sections were off the right edge;
  both federal pages were blank until a button was pressed. `go()` writes an address when the reader opens
  something and `popstate` applies it; `isShown` keeps Back from reloading what is still on screen.
- Donor search lists one organization's spellings under the largest (`sameOrg`). Each keeps its own total:
  listing together is not merging.
- Tests pass on the Mac's newer Node while the container runs Node 22, where `node:sqlite` returns an empty
  blob as null. Run them in the image too: `docker run --rm -v "$PWD/test:/app/test:ro" -v
  "$PWD/package.json:/app/package.json:ro" --entrypoint sh fec-terminal:verify -c 'node --test test/*.test.js'`.

**Built (2026-12-16): donors and state money** (`server/paid.js`, `server/bills.js`, `src/StateMoney.jsx`).
- Owner's decisions: every bill rather than chosen ones; facts and dates, no score.
- Bill votes are not read from capitol.tn.gov in bulk: its robots.txt shuts out every tool but a few
  named search engines. LegiScan's dataset files hold every bill, roll call and member per session.
  Open States has session files too, also behind an account.
- LegiScan's rules for a free key (owner's request, 2026-12-17) are kept in `server/legiscan.js`, the only
  code that contacts it: Sunday list, one download per `dataset_hash` with the ZIP kept in
  `data/legiscan`, one request a second, a monthly count in `ls_ask`, a day's rest after a refusal.
  Per-bill requests (`getMasterListRaw`, `change_hash`, `getBill`) are not used: one request per
  changed bill could use up the month in a busy session, and the session's file holds them all for one.
- First real load 2026-12-17: 10 sessions (2009 on), 84,070 bills, about 100,000 roll calls, 11 requests. All
  wordings were then checked against `isFloor` and `isPassage`. 2009-2010 has almost no House floor votes.
  LegiScan files seven votes of earlier years under a later bill of the same number; they are skipped.
  `passed` is 0 on most 2017-2018 votes that passed, so the pages show the count, not the outcome.
- Only gifts to candidates' own accounts count. Staff pay into their company's PAC every payday
  (General Motors: $8.5M), which is not a gift to a candidate. Leadership PACs and caucuses are not
  traced to a member.
- A name match is exact after dropping suffixes, "the" and "and"; one word left over from a PAC's name
  is never exact ("Stand for Tennessee PAC" is not the supplier Stand). The rest are suggestions, and
  `org_link` holds the decisions. Two state names approved for one donor become one company.
- Gifts by account and date are a table in the name index, so nothing here adds up the ledger live.
- The state's list holds contracts now on file, so companies whose contracts ended are missing.

**Built (2026-12-16): one page per candidate, merge queue** (`server/merge.js`, `src/Merge.jsx`).
- Facts: 97% of counted local gifts have no ZIP. Of 48,600 local donors (one name in one county),
  about 19,300 share a first and last name with a state or federal donor and 900 of them also a ZIP.
- Owner's decision: a name alone is a *possible* match, counted only after approval. `donor_link`
  holds the decisions; `mergeDonorGroups` takes the approved ones as `links`, and `zipOnly` keeps
  local records from joining on name and state.
- A local donor is keyed by county and name, because the same name in two counties is two questions.
- The pairs for every county are worked out with the name index, in its process, so the queue is as
  fresh as the index; decisions apply at once.

**Built (2026-12-16): instant name search** (`server/names.js`, `server/names-build.js`).
- The donor, employer and candidate searches asked the FEC on every press. They now read stored
  records; `web=1` (the Check the FEC button) is the only way they go out.
- Employer and occupation searches took 33 seconds on the live store (4.6M rows) and froze the whole
  app meanwhile, because SQLite runs in the server's own thread. Reading the matching values first
  from the column's index brings that to about half a second. A name search with an employer or state
  filter had the same fault.
- The index is built in a child process for the same reason, and lives outside `./data` so that
  nothing on the Mac can open it.
- Seeing totals side by side showed two state reports counted twice in the ledger ($2,871,609, the
  larger one a second-quarter report of $2,789,417). The state removes an original from an account's
  list when it is amended, and the purge only knew the current list. `tnSupersededReports` uses the
  app's own history of the list; the replaced versions stay in `tn_report_detail`.
- Names are stored in blocks by kind, biggest first, so a search reads matches in order and stops
  after the few it needs, however many there are ("in" matches thousands).

**Built (2026-12-16): reading order** (`local_follow`, `queueDates` and `progress` in
`server/local.js`). Follow a local account or a race; followed first, then home counties, then
newest; pace and finish dates.
- **Lost pages.** Crowded pages were failing with "fetch failed" while their report was stored as
  read: 37 pages in 27 reports, 20 of them Washington County's. The message is Node's, which gives up
  after five minutes without a reply; the cause is the model, which on pages of 30 and more entries
  sometimes starts writing blank lines and never stops. Watched on one page with nothing else
  running: 33,728 tokens in five minutes and still going, and on the next try 33 entries in 35
  seconds. Asking for the answer as a stream does not cure it (it loops just the same, for ten
  minutes instead of five); `ask()` in `server/localread.js` now reads the stream, stops a run of
  blanks at once and asks again, up to four times. Both the old GGUF models and the present ones did
  it. The 27 reports went back in the queue.
- **Stalls.** On 2026-12-16 from 14:19 to 15:15 Ollama loaded no new model for any program on the
  Mac; the one already loaded kept answering. Cause: ollama/ollama issue 19182 (open). Another app
  asked for qwen4 (34.9 GB), which needs gemma4 unloaded first, and every reading request for gemma4
  carried `keep_alive: "30m"`, which cancels that pending unload. Unloading gemma4 by hand cleared it
  within seconds. The reader no longer sends `keep_alive` (the server's own setting, 40 minutes here,
  applies): **do not add it back to any request.** As a guard it also unloads its own other model when
  the one it asked for has not begun to answer after a minute (`LOCAL_OCR_STALL_MS`), and a report
  that loses a page to the connection goes back in the queue instead of being stored as read.
- Pause the live reader before timing anything against Ollama: a test beside it makes both wait.
- **Pages without a printed total.** About 2,300 rows two readings agreed on were held only for that.
  They count now and carry the label (owner's decision). 72 rows of one report would have put its
  spending at $34,866 against the $20,983 it states; `holdOverReport` keeps such rows in review.

**Built (2026-12-16): reliability** (`server/upkeep.js`, `server/verify.js`, `server/mail.js`).
Nightly full integrity check of the live file, weekly test restore, email for `system` alerts, a
"cut off" alert when the last run never shut down, and 180 seconds instead of 30 for a filed report.
- Justin Jones's account stayed incomplete because one report (110318, Early Mid-Year Supplemental
  2023) has 34,114 contributions, $956,587, and the state site took between 19 and more than 32
  seconds to send it. It was the only account of 704 that failed.
- Tried on a copy: with one damaged index page the app still answered and a new backup passed its
  own check, and only the check of the live file noticed. Hence the live file is what is checked.
- `fs.copyFile` spins for ever, on a full core, when the source is shorter than the size the
  container has cached; the test restore copies through a stream instead and compares sizes.
- The test restore starts the real server with `RESTORE_TEST=1`. Any new background timer must be
  skipped when that is set, or a rehearsal would do live work from a copy.

**Built.** Scheduled, checked backups with retention; startup repair of the cache table; one-time
repairs that run only after a backup (state rows re-derived, unlisted committees attached, repeats
marked); Directory → Load filed reports; background PDF reading with hours, a since-date and a
priority lane; local alerts from every sync.

**Rules for repeats** (`markRepeats` in `server/local.js`): a dated row is a repeat when the same
filer has the identical row (kind, name, amount, date) in a later amended report; an undated row
only when the amended report restates at least 80% of the earlier report's rows (three or more);
a loan when the identical loan is on an earlier report. A machine-read loan whose amount is already
counted from an earlier report is held for review rather than counted. Nothing a person ruled on
is changed.

**Not built.** Off-machine copies of the backups; email for ordinary alerts (gifts, filings); alerts for
new lobbying registrations, contracts or incentives; the remaining open asks in section 9.
