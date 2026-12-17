# FEC Records Terminal v4.4

Self-hosted explorer for the OpenFEC API with local-AI donor analysis and Tennessee
state-records search.

## Features

- **Donor ledger** — drill into any candidate from either view to see itemized Schedule A
  contributions: contributor name, city/state, employer, occupation, entity type, date, amount.
  Sorted largest-check-first with keyset "Load 100 more" pagination. "Individuals only" toggle
  filters out PAC/committee transfers. "Group by donor" rolls up repeat gifts, dedupes memo
  lines, and separates WinRed/ActBlue conduit pass-throughs from real donors.
- **Per-donor profiling** — resolves PAC/committee donors against FEC committee records
  (type, designation, connected org, treasurer, who funds *them* this cycle) and writes a
  short AI profile, with links out to FEC, OpenSecrets, and web search.
- **CSV export** — export loaded donor rows (raw or grouped), the money-race summary, or TN
  results. Exports are guarded against spreadsheet formula injection.
- **Local AI analysis** — sends loaded contributions to your Ollama instance. The server computes
  the numbers deterministically (top employers, occupations, in-state vs out-of-state, check-size
  buckets); the model writes the narrative on top of those numbers. qwen3 thinking blocks are
  stripped automatically.
- **Ask AI (agentic Q&A)** — a free-text box on each money-race candidate. Ask anything; an Ollama
  tool-calling loop pulls the candidate's FEC filings (totals, donors, spending, outside money),
  committee identity, TN records, and live web search, then answers with inline citations and a
  streamed "what I'm checking" trace. Numbers are computed server-side (the model never does the
  math), tool output is treated as untrusted data, the loop is iteration/quota-capped, and answers
  are cached + force-refreshable. Needs a tool-capable model (`OLLAMA_TOOL_MODEL`, default
  `mistral-small3.2:latest`, selectable in Admin); web search is optional (`SEARCH_API_KEY`) and
  degrades to FEC/TN/Wikipedia/news when unset.
- **Tennessee tab** — twenty pages in six groups (Candidates, Local, Search money, Follow the money, Public
  money, State filings), all sharing one cache:
  - *Candidate page* — type a name and their page opens; when several people match, pick the accounts
    that are theirs (principal, joint fundraising and leadership PACs, state and local): merged donor list
    (federal $ / state $ / total, identities merged, CSV), where the money comes from (state,
    Tennessee county, ZIP, city), donors' employers matched to federal award recipients and to
    the state lobbying roster, spending and outside money, and — for sitting legislators —
    committee seats and sponsored bills. State rows come from the account's filed reports
    (TREF's own contribution search stops at 500 rows).
  - *Counties and cities* — local offices. Fourteen county election commissions publish their
    filings through one vendor portal; this section indexes every filer and document there,
    loads the itemized rows of reports filed online, reads PDF-only reports by machine, and
    holds anything uncertain in a review queue. See "Local filings" below.
  - *State grants and contracts* — FastTrack economic-development grants by company and county, and the
    state's contracts in force by supplier. Any name opens an **organization page**: incentives,
    contracts, lobbying registration, federal awards in Tennessee, where its employees give, and
    what it or its PAC gives — federal, state and local together.
  - *Results* — Secretary of State precinct results rolled up to county, per race; a candidate's
    name opens their donors.
  - *Outside spending* — state independent expenditures by candidate, for and against, plus an
    IRS-filing lookup for the nonprofits behind them.
  - *By place* — pick a ZIP, county or city: who there gives, and to whom (state + federal).
  - *Lobbyists* — the Ethics Commission roster: employers of lobbyists, lobbyists, who lobbies
    for whom by year.
  - *Legislators* — General Assembly members, committee assignments, sponsored bills, how each
    member voted on a bill (committee and floor), and officials' Statements of Disclosure of
    Interests (sources of income, positions, investments).
  - *Live state lookup* — per-entity workspace on the Tennessee Registry of Election Finance (TREF,
    apps.tn.gov/tncamp): report lists, itemized ledgers, money flows, AI profiles, tracking.
    Name search is a single `%wildcard` contains-match; filters for office, district, party,
    election year and primary/general winners.
  - *Candidates and PACs* — a local index of every candidate and PAC TREF returns (name, treasurer,
    officers, address, results, open/closed). Substring search with zero calls to the state
    site. "Sync current cycles" / "Sync every year since 2002" fill it; closed years are
    fetched once and never again.
  - *Gifts and spending* — the full TREF contributions/expenditures form: contributor, recipient,
    employer, occupation, ZIP, vendor, purpose, amount, type (incl. independent expenditures),
    report type, several report years at once, with top-contributor/recipient/vendor rollups.
  - *Filings* — TREF's report search: every filing of a type/year by office, district or party.
  - *Federal races* — FEC totals for every Tennessee U.S. Senate/House candidate in one call.
  - *Federal money* — USAspending.gov contracts, grants, loans and direct payments by
    Tennessee county or congressional district: recipients, agencies, programs, largest awards.
  Requests to the state site are serialized and rate-spaced.

  State gifts reach *By place*, the Donors tab and employer matches only for accounts whose filed
  reports have been loaded. Candidates and PACs → **Load filed reports** reads them for this cycle's
  candidates and every PAC (one request per report, a few hours for a full pass). It carries on by
  itself after a restart and an hour after the state site fails; Stop keeps what is finished. An
  account the app stopped on twice is set aside and named, and starting the load by hand tries it
  again.

## Getting every federal donor: the bulk load

Admin → *Load bulk data* with **TN individual donors (indiv)** ticked streams the FEC's
nationwide individual-contributions file for each cycle (1–2 GB compressed; only the first zip
entry is requested, nothing is written to disk) and keeps two slices: gifts to committees based
in or linked to Tennessee, and gifts from Tennessee residents to anyone. A cycle takes a few
minutes and adds roughly a million rows. The file contains donors whose giving passed $200; the
smaller earmarked gifts some committees also itemize are only available through the API pull on
the Candidate page. CLI: `node scripts/import-fec-bulk.js --cycles 2026,2024 --indiv`.

## Local filings (county and city offices)

Local candidates file with their county election commission, not the state, and there is no
statewide feed. Fourteen counties (Washington, Sullivan, Greene, Hamblen, Knox, Anderson,
Hamilton, Davidson, Williamson, Rutherford, Maury, Madison, Marion, Shelby) publish through
EasyVote's "Easy Campaign Finance" portal, which answers three public requests per county: every
filer with their documents, itemized contributions, and itemized expenditures. The other 81
counties keep paper at the commission office and are not covered.

Three kinds of data, labelled on every row:

| Label | Where it comes from | Trust |
|---|---|---|
| filed online | the county's own structured data | counted as is |
| from PDF text | a PDF with a text layer, arranged into rows by a local model | counted only if every amount and name is found literally in the page text and the page total adds up |
| OCR | a scanned, often handwritten, page | counted only if two independent readers agree and the form's running total adds up; where the page prints no total, agreement is enough and the row is labelled *no page total* |

Anything that fails a check is stored as *pending*, left out of every total and search, and listed
under Local → Review, where each row sits beside the page it was read from. You can confirm it,
correct it (the machine's original reading is kept), reject it, or add a row the reader missed.
Rows labelled *no page total* go back to review if counting them would put the report above the
receipts or disbursements it states.
Report-level figures (receipts, disbursements, balance) are marked verified only when balance
last report + receipts − disbursements = balance on hand.

Reading needs Ollama on the host with two models that can read images. Defaults: `gemma4:26b-a4b`
reads scanned pages and arranges typed ones, `qwen3.8:27b` reads scanned pages again as the second
opinion. Change them under Local → Counties and reader → **Change the reading models** (only
installed models that read images are offered for scans), or with `LOCAL_OCR_MODEL`,
`LOCAL_OCR_VERIFY_MODEL`, `LOCAL_TEXT_MODEL`. Before it touches a report the reader checks that each
model actually loads; if one does not, it waits and says which. Models that "think" before
answering are told not to (`LOCAL_OCR_THINK=1` lets them): the readings were the same and took a
third of the time. A scanned page takes about 25 seconds with both readers, a typed page about 5,
so the reader runs as a background queue (Local → Counties and reader).

**Follow** (☆) a candidate or committee, or pick a county and an office and follow the whole race:
their reports are read first, in full, whatever the date limit, and a new filing raises an alert
even outside your own counties. Candidates on the federal and state watchlists who have a local
account under the same name are included by themselves. After those come your own counties, then the
rest, newest first. Counties and reader shows the pace over the last three days and, at that pace,
when the followed accounts, each county and the whole backlog will be done.

Tick **Keep reading in the background** and it works through every
waiting report, resumes by itself after a restart, and can be limited to reports filed since a date
and to certain hours of the day (the models share the machine). A report you open and ask to be
read goes ahead of the queue. PDFs are cached under `data/local-pdf` (1.5 GB cap,
`LOCAL_PDF_CACHE_MB`).

Counties that are not online: Local → Counties and reader → upload a PDF you obtained by records
request; it is stored under `data/local-upload` and goes through the same reader and review.

Two corrections are applied to every sync and every read. Rows whose report is missing from the
county's filer list (all of Anderson County, and about 350 committees elsewhere) are attached to a
stand-in filer marked *Unlisted*, so the committee and its totals appear. An entry that is listed
twice — restated in an amended report, or an unpaid loan carried onto later reports — is marked
*repeat* and counted once; it stays visible on its report, and **Correct** counts it again.

Limits: the county search exposes names, dates and amounts only — addresses and employers arrive
when the PDF is read. Handwriting is the weak point; expect most handwritten rows to land in
Review. Unitemized small gifts are only in a report's receipts figure.

## Automatic Tennessee check

Tennessee → Candidates and PACs → *Automatic check* (off by default). Each run re-syncs the current
cycles, then re-reads the report list of every tracked (★) state entity and raises alerts under
the bell for new registrations, new filings, and gifts over the chosen threshold.

## Deploy

```bash
cp .env.example .env     # FEC key + Ollama model
docker compose up -d --build
```

Open http://localhost:3210.

## Ollama integration

The container reaches Ollama on the host at `http://host.docker.internal:11434`
(`extra_hosts: host-gateway` is set for engines that need it; OrbStack resolves it natively).

If the header shows "ollama offline":

1. Native Ollama binds to loopback by default. Launch it with `OLLAMA_HOST=0.0.0.0`
   (`launchctl setenv OLLAMA_HOST 0.0.0.0` then restart Ollama, or set it in the app's plist).
   OrbStack can usually reach host loopback regardless — test before changing anything.
2. Verify from inside the container:
   `docker exec fec-terminal wget -qO- http://host.docker.internal:11434/api/tags`
3. Header shows "(not pulled!)" → `ollama pull qwen3:8b` or change `OLLAMA_MODEL` in `.env`.
4. Admin shows "installed, but Ollama could not run it" → Ollama lists the model but failed to load
   it (an Ollama update can leave an older download unusable). Choose another model there, or pull
   it again. The PDF reader has its own choice under Local → Counties and reader.

`GET /api/ollama/health` reports reachability and available models.

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `FEC_API_KEY` | `DEMO_KEY` | api.data.gov key (free signup, 1,000 req/hr) |
| `OLLAMA_URL` | `http://host.docker.internal:11434` | Ollama endpoint |
| `OLLAMA_MODEL` | `qwen3:8b` | Model for donor narratives/profiles |
| `OLLAMA_TOOL_MODEL` | `mistral-small3.2:latest` | Tool-calling model for Ask AI (needs tool support) |
| `SEARCH_PROVIDER` | `tavily` | Web-search provider for Ask AI: `tavily`, `brave`, or `serpapi` |
| `SEARCH_API_KEY` | _(empty)_ | Web-search key; blank = Ask AI runs on FEC/TN/wiki/news only |
| `OLLAMA_TIMEOUT_MS` | `600000` | Analysis timeout (cold model loads are slow) |
| `PORT` | `3000` | Container listen port |
| `CACHE_TTL_MS` | `21600000` (6h) | FEC response cache lifetime |
| `TN_CACHE_TTL_MS` | `86400000` (24h) | TN registry cache lifetime (open report years) |
| `CACHE_STALE_GRACE_MS` | `1209600000` (14d) | How long expired responses stay available as an outage fallback |
| `TN_SESSION_TTL_MS` | `480000` (8m) | How long a warm TREF session is reused |
| `DATA_DIR` | `./data` | SQLite cache + settings location |
| `BACKUP_EVERY_HOURS` | `24` | Hours between automatic database backups; `0` turns the schedule off |
| `BACKUP_KEEP` | `3` | How many backups to keep in `DATA_DIR/backups` |
| `UPKEEP_HOUR` | `3` | Hour of the night (`LOCAL_TZ`) for the database check, the backup and the weekly test restore |
| `SMTP_USER`, `SMTP_PASSWORD` | — | Account and app password that alert emails are sent from; blank = no email |
| `ALERT_EMAIL_TO`, `ALERT_EMAIL_FROM` | `SMTP_USER` | Who gets alert emails (comma separated), and the sender shown |
| `SMTP_HOST`, `SMTP_PORT` | `smtp.gmail.com`, `465` | Mail server; 465 = TLS, any other port = STARTTLS |
| `TN_REPORT_TIMEOUT_MS` | `180000` | How long to wait for one filed state report (the largest take over half a minute) |
| `SQLITE_MMAP_MB` | `0` | Memory-mapped reads for SQLite. Off by default: unsafe on a Docker bind mount while the bulk importer writes |
| `LOCAL_TZ` | `America/New_York` | Time zone for the PDF reader's reading hours and the night jobs |
| `LOCAL_OCR_THINK` | off | `1` lets "thinking" models reason before reading a page (about three times slower, same readings in testing) |
| `FEC_FETCH_TIMEOUT_MS` | `20000` | Upstream FEC request timeout |

## Caching & settings

Every upstream call goes through a cached gateway — nothing is fetched twice while a good copy
exists:

- **One key per logical request** (path + sorted params, API key excluded), shared by the
  browser proxy and the server-side tools.
- **Cycle-aware lifetimes** — current-cycle FEC data 6 h, the previous cycle 3 days, older
  cycles 14 days; TREF searches 1 day for open report years, 30 days for closed ones.
- **Coalescing** — identical requests already in flight share a single upstream call.
- **Stale-if-error** — expired rows are kept 14 days (`CACHE_STALE_GRACE_MS`) and served,
  flagged, when the FEC or TREF is down or rate-limiting. After an FEC 429 the gateway waits
  out `Retry-After` instead of hammering the API.
- **↺ Refresh** bypasses the cache, but only for data that can still change.
- TREF report details are stored permanently; a warm TREF session is reused across report
  fetches (one request per report instead of four).
- Responses are compressed (brotli/gzip), hashed assets are cached for a year, district
  GeoJSON is streamed from disk with ETags, and fonts are bundled (no Google Fonts request).

**One page per candidate, and the merge queue.** Tennessee → Candidate page lists every donor across a
candidate's federal committees, state account and county or city campaigns, with what each gave in
each system. Local accounts are found by name, so you tick the ones that are the same person (an only
match is ticked for you). Records merge by themselves on name and ZIP. Nearly all local reports give
only a name, so a shared name is marked **possible match** and left out of the donor's combined total
until you approve it. The queue, on the candidate's page and for every county under Tennessee → **Merge
queue**, shows the evidence for and against (lives in that county, same employer, the only one by that
name, how many share it), lets you approve, rule out, or approve all the strong single matches
together, and undoes any of it. Approved local gifts also show in the donor's history on the Donors
tab. Nothing changes in the filings themselves.

**Donors and state money.** Tennessee → **Donors and state money** puts campaign gifts beside what the
state pays and what legislators vote on.
- *Companies the state pays*: every supplier with a state contract and every FastTrack grant recipient
  whose PAC or employees gave to a state candidate, with the gifts inside a window (30 to 180 days) of a
  contract start or a grant. An exact company name counts by itself. A looser one ("CoreCivic, Inc. PAC"
  and "Corecivic of Tennessee LLC") waits under *Names to check* until you approve it, and can be undone.
- *Bills and votes*: every bill in the sessions LegiScan covers, how each member voted, and who gave to the voting members
  before and after. Needs a free LegiScan key (`LEGISCAN_API_KEY` in `.env`). All sessions load by
  themselves, one request each, and are checked on Sundays, when LegiScan remakes its files; only a
  session whose file changed is fetched again. The app sends at most one request a second, shows the
  month's count on the page and stops itself at 500 of the 10,000 a free key allows. Bill, vote and
  member data: [LegiScan](https://legiscan.com), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- The candidate page marks donors the state pays, or whose employer it pays, and a donor's own page
  links to both views. Everything is a fact with a date; nothing is scored, and with every bill included
  most gifts are near some vote by coincidence.

**Follow the money.** Five pages under Tennessee, worked out with the name index, plus a tab on each
candidate's page.
- *Industries*: gifts to state and federal candidates by line of work. A company or PAC is sorted by its
  name, a person by employer and job. Any name can be moved, which counts at once and can be undone.
- *PAC and caucus money*: politicians' own PACs (known from the officers on their registration), caucuses
  and parties: who filled each one and whom it paid. A candidate's **Money in and out** tab follows PAC
  gifts back to the first donors. Those amounts are estimates: a PAC's money is pooled, so each donor is
  given the share they paid in that election cycle.
- *What campaigns bought*: firms and people paid, what for, and which campaigns share a vendor.
- *Outside spending*: state races from the registry, and U.S. House and Senate races from the FEC's 24- and
  48-hour notices, with who funds each spender. For and against are never added together.
- *ActBlue and WinRed*: which campaign each gift passed on by the platforms was for. Kept apart from the
  app's other totals, because campaigns itemize the larger of these gifts themselves.
- *Lobbyists who gave* (under Lobbyists): counted when the donor's job is lobbying or the ZIP code matches;
  a shared name alone waits for approval.
- **Follow** on a candidate's or PAC's page puts each new state or FEC filing under the bell. The bell can
  also email new alerts; that is off until it is ticked.

The federal parts come with Admin → *Load bulk data now*, every week if scheduled. ActBlue and WinRed need
*TN individual donors* ticked.

**Addresses.** Every page has its own address (`#/tennessee/candidate?name=…`), so Back, Forward, refresh
and bookmarks work. The federal pages load as soon as a filter changes.

**Instant name search.** Every stored name (federal candidates and committees, state accounts, county
and city accounts, and donors in all three) is in one full-text index with its totals worked out
ahead. The top search box, the Donors tab and the candidate page answer from stored records and make
no web requests; **Check the FEC** is the button that does, for names outside what is stored (2024 and
2026 gifts to Tennessee committees or from Tennessee residents, plus anything looked up before). Each
word may be the start of a word in the name, in any order. The index is a disposable file in the
container's temporary folder, built by a separate process at startup (about ten seconds) and again
within half an hour of new records; new donors can be found at once. Until it is built, searches read
the tables.

Admin shows cache hit rate, stale-fallback rows, reclaimable space, and has **Compact DB**
(VACUUM). `npm test` runs the storage/search tests against a throwaway database.

**Backups.** A snapshot of the whole database is written to `DATA_DIR/backups` every night at 3 am
(and by Admin → Backup DB); a missed night is made up once it is twelve hours late. Each one is taken inside a single read transaction, opened and
integrity-checked before it is kept, and the newest three are retained; a failed backup raises an
alert under the bell. The folder is on the same disk as the database — copy it elsewhere as well.
One-time data repairs at startup never run without a backup from the last two days.

**Nightly check and test restore.** Before the nightly backup a separate process reads every table
and index of the live database (about 45 seconds; the app keeps answering). The live file is checked
and not the backup, because a backup is written afresh and would hide a damaged index. While a check
fails, no older backup is deleted. Once a week the newest backup is copied aside, the app is started
on the copy with its background work switched off, every record count and dollar total is compared,
and the copy is deleted (about 12 seconds). Admin shows both results and can run either at once.

**Email.** With `SMTP_USER` and `SMTP_PASSWORD` set, trouble with the app itself is emailed: an
unexpected stop, a failed backup, a failed database check or a failed test restore. The first goes
out within a minute; after that they are gathered, at most one email every 15 minutes, and one that
cannot be sent is tried again. Ordinary alerts (new gifts, filings) stay in the app. Admin → **Send a
test email** tries the settings. An app that is down cannot send email: have something outside it,
such as Uptime Kuma, watch `/api/health`.

**Unexpected stops.** The server runs under a small parent process (`server/run.js`). If the server
ends without being asked to, the parent writes the reason (a signal such as `SIGSEGV`, or an exit
code) to the container log and to `DATA_DIR/exits.log`, Docker restarts it, and the alert feed gets
a "stopped unexpectedly" entry. If the container itself was ended with no chance to shut down (a
power cut, a Mac restart), the entry says it was cut off, and when it was last seen. A filed-report load that was running carries on by itself.

All of it lives in SQLite at `DATA_DIR/fec-terminal.db`. The cache and the model
setting survive container rebuilds via the `./data` volume mount. Wikipedia entries live 7 days,
news 1 hour, federal lookups 1 day. The AI model is selectable from the dropdown in the page
header — the choice is stored in SQLite and persists until changed (`OLLAMA_MODEL` env is just
the initial default).

## Endpoints

`web=1` on `/api/donors/search`, `/api/donors/byfield` and `/api/tn/candidate/find` asks the FEC first; without
it they answer from stored records only.

- `/api/fec/*` — allowlisted FEC proxy: `candidates/search/`, `candidate/{id}/totals/`,
  `elections/`, `elections/search/`, `schedules/schedule_a/` (money in), `schedules/schedule_b/`
  (money out), `schedules/schedule_e/` (independent expenditures), `committee/{id}/`, `committees/`
- `POST /api/analyze` — `{donors, candidate, party, cycle, raceState}` → narrative + aggregates
- `POST /api/analyze-donor` — `{donor, candidate, candidateParty, cycle}` → committee identity,
  top funders, links, AI profile (HTTP 207 with identity data if Ollama is down)
- `POST /api/ask` — `{candidateId, committeeId, name, party, state, office, cycle, question, forceRefresh}`
  → streamed NDJSON: `status`/`step`/`tool_result` events as the agent works, then a final
  `answer` event with `{answer, citations, trace, model, cached, at}`. Tools: FEC totals/donors/
  spending/outside, committee lookup, TN records, web search. Cached per candidate+question+model.
- `/api/tn/candidates`, `/api/tn/reports`, `/api/tn/meta`, `/api/tn/health` — TN state records.
  Name searches fan out over "Tennessee/TN/Tennesseans for" prefixes and merge results.
- `POST /api/tn/profile` — `{name, fields, tnId}` → AI profile of a TN candidate/PAC plus
  filing history and research links (HTTP 207 with links if Ollama is down)
- `/api/tn/money?name=&electionYear=&reportYear=` — three TREF ledger searches per entity:
  contributions received (who funds them), contributions given (who they fund), and
  expenditures (vendors & purposes), sorted by amount, capped at 300 rows per section
- `/api/tn/meta` (live election years/offices/parties/report types), `/api/tn/districts?office=`
- `/api/tn/directory?q=&kind=&office=&district=&party=&year=&city=&zip=&winner=&open=` — local
  directory search; `GET|POST /api/tn/directory/sync` — status / start a sync (`{scope: "current"|"all"}`)
- `/api/tn/explore/money?kind=&years=2026,2025&contributor=&recipient=&employer=&occupation=&zip=&by=&vendor=&vendorZip=&purpose=&typeOf=&amountOp=&amount=&reportTypes=`
- `/api/tn/explore/reports?reportYear=&name=&for=&office=&district=&party=&electionYear=&reportTypes=`
- `/api/tn/candidate/find?q=`, `POST /api/tn/candidate/donors|geo|employers|spending`
  (`{committees, cycles, state: [{tnId, name}], candIds}`), `GET|POST /api/tn/candidate/pull`
- `/api/tn/place?zip=|county=|city=`, `/api/tn/ie?year=`
- `/api/tn/local/sources`, `POST /api/tn/local/sync|discover|home`, `/api/tn/local/filers?sub=&q=&office=`,
  `/api/tn/local/filer/:id`, `/api/tn/local/search?q=&kind=out`, `/api/tn/local/doc/:id` (+ `/pdf`,
  `/page/:n`, `POST /read|review|add`), `POST /api/tn/local/item/:id`, `/api/tn/local/review`,
  `GET|POST /api/tn/local/reader[/start|/stop|/models]`
- `POST /api/tn/local/upload?county=&filer=&office=&name=&filed=` (PDF body), `/api/tn/local/match?name=`,
  `/api/tn/local/place?zip=|city=`
- `/api/tn/state/incentives?q=&county=`, `/api/tn/state/contracts?q=&type=`, `/api/tn/org?name=`
- `/api/tn/results/elections`, `/api/tn/results?election=YYYYMMDD&office=&type=&county=`
- `/api/tn/legislature/bill?number=&ga=`, `/api/tn/interests?last=&year=&scope=`, `/api/tn/interests/view`
- `/api/tn/nonprofit?q=|ein=`
- `/api/tn/lobby?q=`, `/api/tn/lobby/employer/:id`, `/api/tn/lobby/lobbyist/:id`
- `/api/tn/legislature`, `/api/tn/legislature/member?chamber=H|S&district=`
- `GET|POST /api/tn/auto`, `POST /api/tn/auto/run`
- `GET /api/tn/backfill`, `POST /api/tn/backfill/start|stop` — load every account's filed reports
- `GET /api/tn/merge/queue` (`county`, `strength`, `min`, `q`, `offset`), `GET /api/tn/merge/done`
- `POST /api/tn/merge` (`{items: [{local, donor}], decision: "same" | "different"}`), `POST /api/tn/merge/strong` (`{expect}`), `POST /api/tn/merge/undo` (`{batch}` or `{local, donor}`)
- `GET /api/tn/paid` (`q`, `who=self|staff`, `office`, `days`, `near=1`, `public=1`, `sort`), `GET /api/tn/paid/company?key=`
- `GET /api/tn/paid/names`, `GET /api/tn/paid/find?q=`, `POST /api/tn/paid/link` (`{org, payee, decision: "same" | "different" | "undo"}`)
- `GET /api/tn/votes/status`, `POST /api/tn/votes/load`, `GET /api/tn/votes/bills` (`session`, `q`, `subject`, `contested=1`, `sort`, `days`), `GET /api/tn/votes/bill?id=&roll=&days=`, `GET /api/tn/votes/donor?dk=|org=`
- `GET /api/tn/local/follows`, `POST /api/tn/local/follow` — read first: `{filerId}` or `{sub, office}`, with `on: false` to stop
- `POST /api/tn/local/reader/auto` — background reading: `{enabled, since, fromHour, toHour, includeEfiled, subs}`
- `GET|POST /api/admin/backup`, `POST /api/admin/backup-schedule` (`{enabled, everyHours, keep}`)
- `GET /api/admin/upkeep`, `POST /api/admin/upkeep/run` (`{job: "integrity" | "restore"}`), `POST /api/admin/mail/test`
- `/api/tn/federal/races?cycle=` — FEC totals for every TN federal candidate, grouped by race
- `/api/tn/federal/spending/geo|summary|awards?fy=&county=&district=&group=&q=` — USAspending
- `/api/health`, `/api/ollama/health` — Homepage-widget friendly

Analyze endpoints are rate-limited to 10 req/min per IP; the FEC proxy to 120 req/min.

## Security posture

Built for trusted local/LAN use: there is no authentication. The server holds your FEC key
server-side, allowlists which FEC endpoints can be proxied, rate-limits per IP, and never
serves HTML error pages on `/api/*` — but if you expose it to the internet, put it behind a
reverse proxy with auth (or Tailscale/VPN), since anyone who can reach it can spend your FEC
quota and drive your Ollama instance.

Ask AI keeps the model on a short leash: it can only call the fixed server tools (it cannot fetch
arbitrary URLs, so no SSRF), tool output is fed back as data with an explicit instruction to ignore
embedded commands (prompt-injection defense), and the loop is capped on iterations and tool calls.
Note that with a `SEARCH_API_KEY` set, the user's questions/queries are sent to the configured
web-search provider — leave it blank to keep Ask AI fully on-box (FEC/TN/Wikipedia/news only).

## Notes on Schedule A

Itemized data only covers contributions over $200 (plus itemized smaller ones some committees
report). Unitemized small-dollar money appears in totals but has no donor rows — so the ledger
sum will be less than total receipts, by design. Schedule A uses keyset pagination, which is why
the ledger has "Load more" instead of numbered pages.
