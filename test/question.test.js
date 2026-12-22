import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createLookups, registerQuestions, settle, officeStems, countyName, TOOLS, SYSTEM, CANNOT } from "../server/question.js";

// a small store with invented people; the look-ups get a read-only-style handle and stand-ins for the other pages
function store() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE local_filer (filer_id TEXT PRIMARY KEY, county TEXT, display TEXT, office TEXT);
    CREATE TABLE local_doc (doc_id TEXT PRIMARY KEY, filer_id TEXT, kind TEXT, submitted TEXT, extract_status TEXT, efiled INTEGER);
    CREATE TABLE local_item (id INTEGER PRIMARY KEY, doc_id TEXT, filer_id TEXT, kind TEXT, name TEXT, norm TEXT, date TEXT, amount REAL, review TEXT);
    CREATE TABLE tn_penalty (id INTEGER PRIMARY KEY, url TEXT, meeting TEXT, cases TEXT, name TEXT, kind TEXT, amount REAL, total REAL, violation TEXT, sure INTEGER);
    INSERT INTO local_filer VALUES ('F1', 'Washington', 'Dana Rivers', 'County Commission District 3'), ('F2', 'Washington', 'Pat Fox', 'County Commissioner District 5'), ('F3', 'Washington', 'Lee Orr', 'Sheriff'), ('F4', 'Pickett', 'Kim Ash', 'County Commission');
    INSERT INTO local_doc VALUES ('D1', 'F1', 'cfd', '2024-07-10', 'done', 0), ('D2', 'F2', 'cfd', '2026-01-31', 'done', 0), ('D3', 'F2', 'cfd', '2026-07-10', 'none', 0), ('D4', 'F3', 'cfd', '2026-07-10', 'done', 0);
    INSERT INTO tn_penalty VALUES (1, 'https://example.org/minutes.pdf', '2026-03-10', '25-95', 'Joe Marsh', 'assessed', 250, 250, 'late report', 1);`);
  const put = db.prepare("INSERT INTO local_item (doc_id, filer_id, kind, name, norm, date, amount, review) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  put.run("D1", "F1", "contribution", "STONE, CARLA", "CARLA STONE", "2024-05-01", 1000, "ok");
  put.run("D2", "F2", "contribution", "STONE, CARLA", "CARLA STONE", "2025-11-01", 500, "approved");
  put.run("D2", "F2", "contribution", "MADE UP BUILDERS PAC", "MADE UP BUILDERS PAC", "2025-12-01", 750, "ok");
  put.run("D2", "F2", "contribution", "PARK, LOU", "LOU PARK", "2025-12-02", 900, "pending");
  put.run("D4", "F3", "contribution", "VALE, RORY", "RORY VALE", "2026-05-01", 4000, "ok");
  put.run("D1", "F1", "expenditure", "MADE UP PRINTING", "MADE UP PRINTING", "2024-05-02", 300, "ok");
  return db;
}
const COUNTIES = ["Washington", "Pickett", "Van Buren"];
const profile = { matched: (q) => (/stone/i.test(q) ? { donor: [{ name: "STONE, CARLA", total: 1500 }], state: [] } : { donor: [] }), gather: () => [{ id: "gave", title: "Gifts given", count: 2, total: 1500, rows: [{ date: "2024-05-01", who: "STONE, CARLA", other: "Dana Rivers", what: "gift", amount: 1000 }] }, { id: "none", title: "Votes", count: 0, total: null, rows: [] }] };
const bills = { billByNumber: (n) => (/^hb\s*0*5$/i.test(n) ? { id: 300, number: "HB0005", session: "115th", title: "Requires a yearly count of bridges.", statusText: "Introduced", committee: "House Transportation", lastAction: "Assigned to s/c", lastActionDate: "2027-01-20", sponsors: [{ name: "Alice Voter", party: "R" }], cosponsors: 1, votes: 0 } : null) };
const watchdog = { county: (c) => (c === "Pickett" ? { audits: [{ year: "2026", url: "https://example.org/a.pdf", findings: 2 }], investigations: [{ url: "https://example.org/i.pdf", title: "Pickett County Clerk’s Office", date: "2026-12-02" }] } : { audits: [], investigations: [] }) };

test("who funds a county's commissioners: the accounts, the donors, and what is not counted", () => {
  const look = createLookups({ db: store(), counties: COUNTIES, profile, bills, watchdog });
  const r = look.run("county_officials_money", { county: "Washington County", office: "commissioners" });
  assert.deepEqual([r.found, r.county, r.total_listed_by_name, r.reports_cover_years], [2, "Washington", 2250, "2024 to 2026"], "the sheriff is left out; District 3's 'Commission' and District 5's 'Commissioner' are both in");
  assert.deepEqual(r.largest_donors.map((d) => [d.name, d.total, d.gave_to_accounts]), [["STONE, CARLA", 1500, 2], ["MADE UP BUILDERS PAC", 750, 1]]);
  assert.match(r.note, /\$900 more in gifts is held for review and not counted\. 1 of these accounts' reports are not read yet/);
  assert.deepEqual(r.links.slice(0, 2).map((l) => l.href), ["#/tennessee/local?filer=F2", "#/tennessee/local?filer=F1"]);
  assert.ok(r.links.some((l) => l.href === "/api/tn/local/doc/D1/pdf"), "a link to the filing itself");
  assert.equal(look.run("county_officials_money", { county: "Washington" }).found, 3);
  const none = look.run("county_officials_money", { county: "Washington", office: "coroner" });
  assert.deepEqual([none.found, /none with an office like “coroner”/.test(none.note), /Sheriff/.test(none.note)], [0, true, true]);
  assert.match(look.run("county_officials_money", { county: "Van Buren" }).note, /No campaign account of Van Buren County is on file/);
  assert.match(look.run("county_officials_money", { county: "Atlantis" }).note, /not one of Tennessee's 95 counties/);
  assert.deepEqual([officeStems("County Commissioners"), officeStems("school board members"), countyName("washington county, TN", COUNTIES), countyName("van buren", COUNTIES)], [["commission"], ["school", "board"], "Washington", "Van Buren"]);
});

test("the other look-ups: a name, a bill, the Comptroller, penalties", () => {
  const look = createLookups({ db: store(), counties: COUNTIES, profile, bills, watchdog });
  const who = look.run("everything_on_file", { name: "Carla Stone" });
  assert.deepEqual([who.found, who.records.map((x) => [x.kind, x.count, x.total]), who.links[0].href], [1, [["Gifts given", 2, 1500]], "#/search?q=Carla%20Stone"]);
  assert.equal(look.run("everything_on_file", { name: "Nobody Here" }).found, 0);
  const b = look.run("bill", { number_or_words: "HB 5" });
  assert.deepEqual([b.bills[0].number, b.bills[0].where_it_stands, b.bills[0].sponsors, b.links[0].href], ["HB0005", "Introduced", ["Alice Voter (R)"], "#/tennessee/bills?bill=300"]);
  assert.equal(look.run("bill", { number_or_words: "HB 999" }).found, 0);
  const c = look.run("comptroller_reports", { county: "Pickett" });
  assert.deepEqual([c.found, c.yearly_audits, c.links.map((l) => l.href)], [2, [{ year_ended_june_30: "2026", findings: 2 }], ["#/tennessee/watchdog?county=Pickett", "https://example.org/a.pdf", "https://example.org/i.pdf"]]);
  assert.equal(look.run("comptroller_reports", { county: "Washington" }).found, 0);
  const p = look.run("penalties", { name: "marsh" });
  assert.deepEqual([p.found, p.matters[0].what_the_registry_did, p.matters[0].amount], [1, "assessed", 250]);
  assert.deepEqual(look.run("no_such_lookup", {}), { error: "There is no look-up called no_such_lookup.", found: 0 });
  assert.deepEqual(TOOLS.map((t) => t.function.name), look.names);
  assert.match(SYSTEM, /Never add a fact from memory/);
});

test("the look-ups cannot write: on a read-only connection every one of them still works", () => {
  const src = store(), ro = { prepare: (sql) => { assert.match(sql.trim(), /^SELECT\b/i, "only reads"); return src.prepare(sql); } };
  const look = createLookups({ db: ro, counties: COUNTIES, profile, bills, watchdog });
  for (const [n, a] of [["county_officials_money", { county: "Washington", office: "commission" }], ["everything_on_file", { name: "Carla Stone" }], ["bill", { number_or_words: "bridges count" }], ["comptroller_reports", { county: "Pickett" }], ["penalties", { name: "Joe Marsh" }]]) assert.ok(!look.run(n, a).error, n);
});

test("when the records hold no answer the app says so itself, whatever the model wrote", async () => {
  assert.deepEqual(settle({ answer: "They are funded by the moon.", runs: [] }), { cannot: true, answer: `${CANNOT} The model ran no look-up for it, so nothing was read.`, facts: [], links: [] });
  const look = createLookups({ db: store(), counties: COUNTIES, profile, bills, watchdog });
  const miss = { name: "county_officials_money", args: { county: "Van Buren" }, result: look.run("county_officials_money", { county: "Van Buren" }) };
  const out = settle({ answer: "Van Buren County commissioners raised $1 million.", runs: [miss] });
  assert.equal(out.cannot, true);
  assert.match(out.answer, /^The app's data can't answer that\. It looked for county campaign accounts in Van Buren County and found nothing\. No campaign account of Van Buren County is on file/);
  const hit = { name: "county_officials_money", args: {}, result: look.run("county_officials_money", { county: "Washington", office: "commission" }) };
  const good = settle({ answer: "Carla Stone is the largest donor.", runs: [miss, hit] });
  assert.deepEqual([good.cannot, good.answer, good.facts.length, good.links.length > 2], [false, "Carla Stone is the largest donor.", 1, true]);
  assert.match(settle({ answer: "", runs: [hit] }).answer, /wrote no answer/);

  // the route: the model's part is a stand-in that calls one look-up and writes a sentence
  const routes = {}, app = { get: (p, f) => { routes[`get ${p}`] = f; }, post: (p, ...f) => { routes[`post ${p}`] = f[f.length - 1]; } };
  const seen = [];
  registerQuestions(app, { lookups: look, model: () => "stand-in", runAgent: async ({ question, execTool, tools, systemPrompt, limits }) => { seen.push({ question, tools: tools.length, systemPrompt, limits }); const r = await execTool("county_officials_money", /washington/i.test(question) ? { county: "Washington", office: "commissioners" } : { county: "Van Buren" }); assert.ok(!("links" in r) && !("facts" in r), "the model is given the figures, not the page links"); return { answer: "Two accounts; Carla Stone gave the most.", model: "stand-in" }; } });
  const ask = async (question) => { const lines = []; let code = 200, body = null; const res = { status: (c) => { code = c; return res; }, json: (x) => { body = x; }, setHeader() {}, write: (s) => lines.push(JSON.parse(s)), end() {}, on() {} }; await routes["post /api/question"]({ body: { question } }, res); return { code, body, lines }; };
  const a = await ask("Who funds Washington County commissioners?");
  const ans = a.lines.find((l) => l.type === "answer");
  assert.deepEqual([ans.cannot, ans.answer, ans.lookups, ans.facts[0].title], [false, "Two accounts; Carla Stone gave the most.", [{ name: "county_officials_money", args: { county: "Washington", office: "commissioners" }, found: 2 }], "Washington County, offices like “commissioners”: 2 accounts, $2,250 in gifts listed by name (reports from 2024 to 2026)"]);
  assert.deepEqual(seen[0].limits, { iters: 5, calls: 6, nudges: 1 });
  const b = (await ask("Who funds Van Buren County commissioners?")).lines.find((l) => l.type === "answer");
  assert.equal(b.cannot, true);
  assert.match(b.answer, /^The app's data can't answer that\./);
  assert.equal((await ask("Hi")).code, 400);
});
