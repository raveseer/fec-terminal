import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { listSources, registerSources } from "../server/sources.js";

// Stand-ins for what each part of the app records about itself. Nothing here asks any source.
const T = Date.parse("2026-12-23T12:00:00Z");
function make(over = {}) {
  const db = new DatabaseSync(":memory:"), set = new Map(Object.entries({ alertScanAt: String(T - 3_600_000), stateLateAt: String(T - 7_200_000), lobbySyncAt: String(T - 86_400_000), tnPaymentYears: JSON.stringify({ 2026: { at: T - 5000 }, 2027: { at: T - 100 } }), localSyncAt: String(T - 9000),
    localReaderAuto: JSON.stringify({ enabled: true }), ...(over.settings || {}) }));
  db.exec(`CREATE TABLE local_source (sub TEXT PRIMARY KEY, customer_id TEXT NOT NULL, county TEXT, synced_at INTEGER, error TEXT);
    CREATE TABLE tn_result (election TEXT, county TEXT);
    INSERT INTO local_source VALUES ('pickettcountytn', '77', 'Pickett', ${T - 50_000}, NULL), ('madeupcountytn', '78', 'Madeup', ${T - 90_000}, 'HTTP 500'), ('statelate', '', 'State', NULL, 'the list came back empty');
    INSERT INTO tn_result VALUES ('20261103', 'Pickett'), ('20260806', 'Pickett');`);
  const run = (more = {}) => ({ running: false, what: "", errors: [], lastRunAt: T - 1000, ...more });
  const ctx = { db, settingGet: (k) => set.get(k) ?? null, STATE_LATE: "statelate",
    bulk: { sched: () => ({ enabled: true, everyHours: 168, cycles: [], oth: true, indiv: false }), last: () => ({ at: T - 86_400_000, ok: true }), nextAt: () => T + 6 * 86_400_000, running: () => false },
    congress: { status: () => run() }, penalties: { status: () => run({ errors: ["tn.gov → HTTP 503"] }) }, interests: { status: () => run({ on: true }) }, watchdog: { status: () => ({ on: false, running: false, what: "", errors: [], lastAt: T - 2000 }) },
    bills: { trackerStatus: () => ({ key: true, daily: { on: true, at: T - 3000, running: false, error: null } }), status: () => ({ key: true, running: false, session: null, error: null, checkedAt: T - 4000, next: T + 4000 }) },
    local: { state: { running: true, current: "Pickett" }, sites: { status: () => ({ running: false, current: null, paused: false, sites: [{ county: "Madeup", checkedAt: T - 6000, error: null }] }) } },
    results: { status: () => ({ running: false, what: "", errors: [], notes: ["Call the Map has published no results file for 2028 yet."], lastRunAt: T - 7000, next: T + 7000, every: "daily until every race is certified, then weekly" }) },
    members: () => ({ at: T - 8000, running: false }), tnAuto: () => ({ enabled: false, everyHours: 24 }), tnAutoLast: () => ({ at: T - 9000, ok: false, error: "the Registry did not answer" }), tnAutoRunning: () => false,
    backfill: () => ({ last: { at: T - 1, errors: [] }, running: false, current: null }), ...(over.ctx || {}) };
  return { ctx, rows: () => listSources(ctx), by: (id) => listSources(ctx).find((r) => r.id === id) };
}

test("every source is on a schedule, has a button, is uploaded by the reader, or is read as pages need it", () => {
  const m = make(), rows = m.rows();
  assert.equal(rows.length, 29);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  for (const r of rows) {
    assert.ok(["schedule", "button", "asked", "once", "upload"].includes(r.kind), r.id);
    assert.ok(r.name && r.what && r.keeps && r.group, r.id);
    if (r.kind === "button") assert.ok(r.run?.url, `${r.id} is a button with nothing to press`);
    if (r.kind === "schedule" && r.id !== "local-reader") assert.ok(r.run, `${r.id} can be read now as well`);
  }
  // the state's count is the one the reader brings in by hand: a link to the file and an upload, never a request by the app
  const up = rows.filter((r) => r.kind === "upload");
  assert.deepEqual(up.map((r) => r.id), ["tn-sos"]);
  assert.match(up[0].note, /turn programs away, so the app asks them for nothing/);
  assert.deepEqual([up[0].run, up[0].lastAt, up[0].lastText, up[0].page.hash], [{ special: "scroll", target: "state-file", label: "Download and upload", tip: "Goes to the link to the state’s file and the upload, further down this panel." }, null, "2 elections on file, none uploaded yet", "#/tennessee/results"]);
  assert.equal(make({ settings: { tnResultFiles: JSON.stringify({ 20261103: { at: T - 500 }, 20260806: { at: T - 900 } }) } }).by("tn-sos").lastAt, T - 500);
  assert.deepEqual([...new Set(rows.map((r) => r.group))], ["Federal: the FEC and Congress", "Tennessee: state government", "Tennessee: counties", "Election results", "Read when a page asks"]);
});
test("a schedule that is switched off shows as off, with where to switch it on, and can still be run by hand", () => {
  const m = make(), daily = m.by("tn-daily"), dog = m.by("watchdog");
  assert.deepEqual([daily.kind, daily.auto, daily.nextAt, daily.error, daily.run.url], ["schedule", false, null, "the Registry did not answer", "/api/tn/auto/run"]);
  assert.match(daily.keeps, /switched off \(switch it on under Tennessee › Candidates and PACs\)/);
  assert.deepEqual([dog.auto, dog.keeps, dog.run.url], [false, "its schedule is paused (resume it on its page)", "/api/tn/watchdog/sync"]);
  // the alert scan rides on two other schedules: here only the FEC load is on
  assert.deepEqual([m.by("alerts").auto, m.by("alerts").keeps, m.by("alerts").lastAt], [true, "runs after each scheduled FEC load", T - 3_600_000]);
  const none = make({ ctx: { bulk: { sched: () => ({ enabled: false }), last: () => null, nextAt: () => null, running: () => false } } });
  assert.deepEqual([none.by("alerts").auto, none.by("fec-bulk").auto, none.by("fec-bulk").nextAt, none.by("fec-bulk").lastAt], [false, false, null, null]);
});
test("last read, last problem, what is running and what the button sends", () => {
  const m = make();
  const bulk = m.by("fec-bulk");
  assert.deepEqual([bulk.lastAt, bulk.error, bulk.nextAt, bulk.keeps, bulk.run.body], [T - 86_400_000, null, T + 6 * 86_400_000, "read every 7 days", { cycles: "auto", oth: true, indiv: false }]);
  assert.match(bulk.note, /individual donors is not part of the schedule/);
  assert.equal(m.by("penalties").error, "tn.gov → HTTP 503");
  assert.deepEqual([m.by("tn-late").lastAt, m.by("tn-late").error], [T - 7_200_000, "the list came back empty"]);
  const portals = m.by("local-portals");
  assert.deepEqual([portals.lastAt, portals.error, portals.running, portals.doing, portals.auto], [T - 50_000, "1 of 2 counties could not be read last time", true, "reading Pickett", true]);
  assert.deepEqual([m.by("tn-checkbook").lastAt, m.by("tn-checkbook").run.method, m.by("tn-lobby").run, m.by("tn-lobby").lastAt], [T - 100, "POST", { url: "/api/tn/lobby?_refresh=1", method: "GET", label: "Read now", tip: "" }, T - 86_400_000]);
  assert.deepEqual([m.by("results").run.url, m.by("results").note, m.by("results").nextAt], ["/api/results/refresh", "Call the Map has published no results file for 2028 yet.", T + 7000]);
  assert.deepEqual([m.by("members").run.special, m.by("members").lastAt, m.by("members").auto], ["members", T - 8000, true]);
  assert.deepEqual([m.by("local-reader").run, m.by("local-reader").auto, m.by("zip-county").kind, m.by("fec-lookups").kind], [null, true, "once", "asked"]);
});
test("without a LegiScan key the bills rows say so and offer no button; a county-site problem names the county", () => {
  const m = make({ ctx: { bills: { trackerStatus: () => ({ key: false, daily: { on: true, at: null, running: false, error: null } }), status: () => ({ key: false, running: false, error: null, checkedAt: null, next: null }) },
    local: { state: { running: false, current: null }, sites: { status: () => ({ running: false, paused: true, sites: [{ county: "Madeup", checkedAt: null, error: "HTTP 404" }, { county: "Pickett", checkedAt: T, error: null }] }) } } } });
  assert.deepEqual([m.by("bills-daily").auto, m.by("bills-daily").run, m.by("bills-daily").keeps, m.by("bills-weekly").run], [false, null, "needs a LegiScan key, which is not set", null]);
  assert.deepEqual([m.by("local-sites").auto, m.by("local-sites").error, m.by("local-sites").from, m.by("local-sites").lastAt], [false, "Madeup: HTTP 404", "Madeup, Pickett", T]);
});
test("a part whose record cannot be read does not take the list down with it", () => {
  const m = make({ ctx: { congress: { status: () => { throw new Error("no such table: us_vote"); } } } }), rows = m.rows();
  assert.equal(rows.length, 29);
  assert.deepEqual([rows.find((r) => r.group === "Could not be read").what, rows.some((r) => r.id === "congress"), rows.some((r) => r.id === "results")], ["no such table: us_vote", false, true]);
  let out; registerSources({ get: (p, f) => { if (p === "/api/admin/data-sources") f({}, { json: (x) => { out = x; } }); } }, m.ctx);
  assert.equal(out.sources.length, 29);
});

test("the reading status counts every queue and says whether the reader is moving, without touching it", async () => {
  const { readingStatus } = await import("../server/sources.js");
  const now = Date.parse("2026-12-25T20:00:00Z"), H = 3_600_000, db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE local_doc (doc_id TEXT, sub TEXT, kind TEXT, efiled INTEGER, extract_status TEXT, extracted_at INTEGER, first_seen INTEGER, needs_review INTEGER);
    CREATE TABLE local_item (id INTEGER PRIMARY KEY, review TEXT);
    CREATE TABLE tn_investigation (url TEXT, read_at INTEGER, error TEXT);
    CREATE TABLE tn_audit (county TEXT, checked_at INTEGER, error TEXT);
    CREATE TABLE tn_interest (fid TEXT, read_at INTEGER, error TEXT);
    CREATE TABLE el_county_doc (url TEXT, read_at INTEGER, error TEXT);
    INSERT INTO local_doc VALUES ('a', 'pickettcountytn', 'cfd', 0, 'done', ${now - 10 * 60_000}, ${now - 90 * H}, 1), ('b', 'pickettcountytn', 'cfd', 0, 'done', ${now - 5 * H}, ${now - 90 * H}, 0), ('c', 'pickettcountytn', 'cfd', 0, 'done', ${now - 50 * H}, ${now - 90 * H}, 0),
      ('d', 'pickettcountytn', 'cfd', 0, 'none', NULL, ${now - 2 * H}, 0), ('e', 'pickettcountytn', 'interim', 0, 'reading', NULL, ${now - 90 * H}, 0), ('f', 'pickettcountytn', 'cfd', 0, 'failed', ${now - 3 * H}, ${now - 90 * H}, 0),
      ('g', 'pickettcountytn', 'cfd', 1, 'none', NULL, ${now - 90 * H}, 0), ('h', 'pickettcountytn', 'other', 0, 'none', NULL, ${now - 90 * H}, 0),
      ('s1', 'statelate', 'interim', 0, 'done', ${now - 30 * H}, ${now - 90 * H}, 0), ('s2', 'statelate', 'interim', 0, 'done', ${now - 2 * H}, ${now - 90 * H}, 0);
    INSERT INTO local_item (review) VALUES ('pending'), ('pending'), ('ok');
    INSERT INTO tn_investigation VALUES ('1', ${now - 40 * H}, NULL), ('2', NULL, NULL), ('3', ${now - H}, 'unreadable');
    INSERT INTO tn_audit VALUES ('Pickett', ${now - 70 * H}, NULL), ('Madeup', ${now - 70 * H}, 'no summary is posted at the usual address');
    INSERT INTO tn_interest VALUES ('1', ${now - 60 * H}, NULL), ('2', ${now - H}, NULL), ('3', NULL, NULL);
    INSERT INTO el_county_doc VALUES ('u', ${now - 60 * H}, NULL);`);
  const reader = { running: true, current: { name: "Dana Rivers, 2nd quarter report" }, autoCfg: { enabled: true }, inHours: true, modelDown: null, waitingFor: null, note: null, progress: { perDay: 3, doneAt: now + 16 * H } };
  const s = readingStatus({ db, STATE_LATE: "statelate", local: { reading: () => reader } }, now), by = Object.fromEntries(s.queues.map((q) => [q.id, q]));
  assert.deepEqual(s.queues.map((q) => q.id), ["campaigns", "state-late", "investigations", "audits", "interests", "results"]);
  // paper reports only: one filed online, a document that is not a report and the state's late reports are not this queue
  assert.deepEqual([by.campaigns.read, by.campaigns.waiting, by.campaigns.failed, by.campaigns.day, by.campaigns.hour, by.campaigns.arrived, by.campaigns.lastAt], [3, 2, 1, 2, 1, 1, now - 10 * 60_000]);
  assert.deepEqual([by.campaigns.moving, by.campaigns.why, by.campaigns.perDay, by.campaigns.doneAt], [true, "", 3, now + 16 * H]);
  assert.deepEqual(s.reader, { running: true, current: "Dana Rivers, 2nd quarter report", auto: true, inHours: true, modelDown: null, note: null });
  assert.deepEqual([by["state-late"].read, by["state-late"].waiting, by["state-late"].day], [2, 0, 1]);
  assert.deepEqual([by.investigations.read, by.investigations.waiting, by.investigations.failed, by.investigations.day], [1, 1, 1, 0]);
  assert.deepEqual([by.audits.read, by.audits.failed, by.audits.failedWord], [1, 1, "not posted by the Comptroller"]);
  assert.deepEqual([by.interests.read, by.interests.waiting, by.interests.day, by.results.read], [2, 1, 1, 1]);
  assert.deepEqual(s.held, { entries: 2, reports: 1 });
  // stopped, and why: each reason in its own words
  const why = (over) => readingStatus({ db, STATE_LATE: "statelate", local: { reading: () => ({ ...reader, running: false, current: null, ...over }) } }, now + 2 * H).queues[0];
  assert.deepEqual([why({}).moving, why({}).why], [false, "the reader is not running; it starts by itself a few minutes after a restart"]);
  assert.equal(why({ autoCfg: { enabled: false } }).why, "reading in the background is switched off");
  assert.equal(why({ inHours: false }).why, "it is outside the hours set for reading");
  assert.equal(why({ modelDown: "no answer in 60 seconds" }).why, "the model is not answering: no answer in 60 seconds");
  assert.equal(why({ running: true }).why, "it is between reports");
  // without the reader to ask, the counts still come
  const bare = readingStatus({ db, STATE_LATE: "statelate" }, now);
  assert.deepEqual([bare.reader, bare.queues[0].waiting, bare.queues[0].perDay, bare.queues[0].moving], [null, 2, null, false]);
  // it only reads: nothing in the function writes
  const src = (await import("node:fs")).readFileSync(new URL("../server/sources.js", import.meta.url), "utf8"), fn = src.slice(src.indexOf("export function readingStatus"), src.indexOf("export function registerSources"));
  assert.equal(/\b(INSERT|UPDATE|DELETE|settingSet|\.run\()/.test(fn), false);
});
