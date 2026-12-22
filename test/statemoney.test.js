import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-state-"));
process.env.DATA_DIR = dir;
const { rawDb, settingGet, settingSet } = await import("../server/db.js");
const { createNames } = await import("../server/names.js");
const { orgKey, isOrgName, pacBases, donorOrg, suggestOrgs, orgWords, isPublic, registerPaid } = await import("../server/paid.js");
const { registerBills, matchMembers, packVotes, unpackVotes, voteOf, isFloor, isPassage } = await import("../server/bills.js");
const { createLegiScan, filesSince } = await import("../server/legiscan.js");

const db = rawDb(), now = Date.now();
db.exec(`CREATE TABLE IF NOT EXISTS tn_incentive (id INTEGER PRIMARY KEY, company TEXT NOT NULL, norm TEXT, landed TEXT, capital REAL, jobs_incent INTEGER, jobs_new INTEGER, type TEXT, county TEXT, tier TEXT, fjtap REAL, fidp REAL, ed REAL, total REAL, status TEXT NOT NULL, fetched_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS tn_contract (contract TEXT NOT NULL, supplier TEXT NOT NULL, norm TEXT, type TEXT, descr TEXT, begin TEXT, expire TEXT, amount REAL, local_avail TEXT, fetched_at INTEGER NOT NULL, PRIMARY KEY (contract, supplier));`);
const contract = db.prepare("INSERT INTO tn_contract VALUES (?, ?, '', '', ?, ?, '2030-01-01', ?, '', 1)");
contract.run("1", "ACME ROAD BUILDERS LLC", "Paving", "2025-04-01", 500000);
contract.run("2", "Stand", "Recovery", "2024-01-01", 1000);
contract.run("3", "BELLSOUTH TELECOMMUNICATIONS LLC", "Phones", "2023-01-01", 9000);
contract.run("4", "CITY OF OAKVILLE", "Grant", "2025-01-01", 100);
contract.run("5", "CORECARE OF TENNESSEE LLC", "Care", "2025-01-01", 70000);
db.prepare("INSERT INTO tn_incentive (company, landed, county, total, status, fetched_at) VALUES ('Widget Works, Inc.', '2025-02-01', 'Knox', 250000, 'contracted', 1)").run();
const ent = db.prepare("INSERT INTO tn_entity (tn_id, year, kind, name, party, office, district, first_seen, fetched_at) VALUES (?, '2026', ?, ?, ?, ?, ?, 1, 1)");
ent.run("10", "candidate", "VOTER, ALICE M.", "Republican", "House of Representatives", "07");
ent.run("11", "candidate", "NAY, ROBERT", "Democrat", "House of Representatives", "08");
ent.run("12", "candidate", "SAME, PAT", "Republican", "Governor", null);
ent.run("90", "pac", "ACME PAC", null, "PAC", null);
const gift = db.prepare("INSERT INTO contributions (source, sub_id, kind, donor_key, donor_name, employer, entity_type, recipient_id, recipient_name, date, amount, memo, first_seen, fetched_at) VALUES ('tn', ?, 'contribution', ?, ?, ?, ?, ?, '', ?, ?, 0, 1, 1)");
let sub = 0;
const give = (name, employer, type, rid, date, amount) => { const k = `${name.replace(/[^A-Z ]/g, "").trim()}|TN`; gift.run(`s${++sub}`, k, name, employer, type, rid, date, amount); db.prepare("INSERT OR IGNORE INTO donor_names (donor_key, donor_name) VALUES (?, ?)").run(k, name); return k; };
give("ACME ROAD BUILDERS, LLC, TENNESSEE PAC", null, null, "10", "2025-03-01", 1000);
const jane = give("DOE, JANE", "Acme Road Builders", "IND", "10", "2025-03-20", 200);
give("DOE, JANE", "Acme Road Builders", "IND", "11", "2025-06-20", 50);
give("DOE, JANE", "Acme Road Builders", "IND", "90", "2025-03-20", 9999); // into the company's own PAC
give("STAND FOR TENNESSEE PAC", null, null, "10", "2025-03-05", 700);
give("CORECARE, INC. PAC", null, null, "11", "2025-03-06", 800);
give("AT&T TENNESSEE PAC", null, null, "11", "2025-03-07", 900);
give("SMITH, SAM", "RETIRED", "IND", "10", "2025-03-08", 25);
give("SMITH, SAM", "Widget Works Inc", "IND", "12", "5201-10-15", 10);
after(() => { names.close(); try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(names.dir, { recursive: true, force: true }); } catch { /* temp */ } });

const names = createNames({ db, dataDir: dir });
const routes = {}, app = { get: (p, f) => { routes[`get ${p}`] = f; }, post: (p, f) => { routes[`post ${p}`] = f; } };
const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body }, res); return { code, ...out }; };
const paid = registerPaid(app, { db, names });

// a dataset in LegiScan's documented layout
function zipOf(files) {
  const parts = [], dirs = []; let at = 0;
  for (const [name, obj] of files) {
    const raw = zlib.deflateRawSync(Buffer.from(JSON.stringify(obj))), n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(raw.length, 18); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(raw.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, raw); dirs.push(c, n); at += 30 + n.length + raw.length;
  }
  const d = Buffer.concat(dirs), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
const person = (id, first, last, party, district, nickname = "") => [`TN/x/people/${id}.json`, { person: { people_id: id, name: `${first} ${last}`, first_name: first, middle_name: "", last_name: last, nickname, party, role: "Rep", district } }];
const roll = (id, bill, date, desc, votes, extra = {}) => [`TN/x/vote/${id}.json`, { roll_call: { roll_call_id: id, bill_id: bill, date, desc, chamber: "H", yea: votes.filter((v) => v[1] === 1).length, nay: votes.filter((v) => v[1] === 2).length, nv: 0, absent: 0, passed: 1, votes: votes.map(([p, v]) => ({ people_id: p, vote_id: v })), ...extra } }];
const bill = (id, number, title, subjects = []) => [`TN/x/bill/${number}.json`, { bill: { bill_id: id, bill_number: number, title, description: title, status: 4, status_date: "2025-04-20", url: "u", state_link: "s", subjects: subjects.map((s) => ({ subject_name: s })), sasts: [{ type_id: 1, sast_bill_number: "SB0002" }] } }];
const crowd = Array.from({ length: 20 }, (_, i) => [500 + i, 2]);
const files = [person(1, "Alice", "Voter", "R", "HD-007"), person(2, "Bob", "Nay", "D", "HD-008"), person(3, "Pat", "Same", "R", "HD-001"), bill(100, "HB0001", "An act about roads", ["Highways"]), bill(101, "HB0002", "An act about nothing"),
  roll(1000, 100, "2025-03-25", "House Transportation Committee: recommended for passage", [[1, 1]]), roll(1001, 100, "2025-04-10", "House Floor Vote: passage on third consideration", [[1, 1], [2, 2], ...crowd]), roll(1002, 100, "2025-04-11", "House Floor Vote: motion to table amendment #1", [[1, 2]]), roll(1003, 101, "2025-04-15", "House Floor Vote: passage on third consideration", [[1, 1], [2, 1]])];
const asked = [];
const server = (hash, list) => async (url) => { const q = new URL(url).searchParams; asked.push(q.get("op")); return { ok: true, json: async () => (q.get("op") === "getDatasetList" ? { status: "OK", datasetlist: [{ session_id: 7, year_start: 2025, year_end: 2026, special: 0, session_name: "114th", dataset_hash: hash, dataset_date: "2026-12-13", access_key: "k" }] } : { status: "OK", dataset: { zip: zipOf(list).toString("base64") } }) }; };
let reply = server("h1", files);
const HOUR = 3_600_000, DAY = 24 * HOUR, zips = path.join(dir, "legiscan");
let time = Date.parse("2026-12-17T17:00:00Z"), secret = "SECRETKEY"; // a Thursday
const bills = registerBills(app, { db, names, paid, settingGet, settingSet, dir: zips, now: () => time, gap: 0, fetcher: (...a) => reply(...a), key: () => secret, background: false });

test("a company's name is the same however it is written", () => {
  assert.equal(orgKey("Blue Cross Blue Shield of Tennessee"), orgKey("BLUECROSS BLUESHIELD OF TN, INC."));
  assert.equal(orgKey("CITIZENS&#039; BANK"), orgKey("Citizens Bank"));
  assert.equal(orgKey("Retired"), "");
  assert.equal(orgKey("self-employed"), "");
  assert.ok(isPublic("KNOX COUNTY GOVERNMENT") && !isPublic("KNOXVILLE PAVING"));
  assert.ok(pacBases("CHARTER COMMUNICATIONS INC., TENNESSEE PAC").some((w) => w.join(" ") === "CHARTER COMMUNICATIONS"));
  assert.deepEqual(pacBases("KNOXVILLE PAVING"), []);
});
test("one word left over from a PAC's name is never an exact match", () => {
  const has = (k) => ["STAND", "ACMEROADBUILDERS"].includes(k);
  assert.notEqual(donorOrg("STAND FOR TENNESSEE PAC", has).key, "STAND");
  assert.equal(donorOrg("ACME ROAD BUILDERS PAC", has).key, "ACMEROADBUILDERS");
});
test("a company with a comma in its name is not a person", () => {
  assert.ok(isOrgName("CHARTER COMMUNICATIONS INC., TENNESSEE PAC") && isOrgName("KROGER"));
  assert.ok(!isOrgName("O&#039;BRIEN, JOHN") && !isOrgName("PAC, JOHN", "IND"));
});
test("suggestions need a shared beginning, and never point at a government", () => {
  const o = (name) => ({ key: orgKey(name), words: orgWords(name), pub: isPublic(name) });
  const s = suggestOrgs([o("NORFOLK SOUTHERN CORPORATION"), o("JOHNSON POSS KIRBY"), o("OAKVILLE GRILL")], [o("Norfolk Southern Railway Company"), o("JOHNSON & JOHNSON"), o("CITY OF OAKVILLE")]);
  assert.deepEqual([...s.keys()], [orgKey("NORFOLK SOUTHERN CORPORATION")]);
});
test("votes pack and unpack", () => {
  const a = unpackVotes(packVotes([{ people_id: 22000, vote_id: 2 }, { people_id: 5, vote_id: 1 }, { people_id: 9, vote_id: 4 }]));
  assert.deepEqual([voteOf(a, 22000), voteOf(a, 5), voteOf(a, 9), voteOf(a, 6)], [2, 1, 4, 0]);
  assert.ok(isFloor({ desc: "Senate Floor Vote", chamber: "S" }) && !isFloor({ desc: "House Finance Committee", chamber: "H", yea: 60 }));
  // wordings from real Tennessee files
  for (const d of ["FLOOR VOTE: CONSENT CALENDAR PASSAGE ON THIRD CONSIDERATION", "FLOOR VOTE: as Amended Third Consideration 4/10/2025", "FLOOR VOTE: Motion to Adopt", "FLOOR VOTE: AS AMENDED MOTION TO ADOPT", "FLOOR VOTE: CONCUR IN HOUSE AMEND# 2", "FLOOR VOTE: MOTION TO ADOPT CONFERENCE COMMITTEE REPORT"]) assert.ok(isPassage(d), d);
  for (const d of ["Motion to table amendment #1", "FLOOR VOTE: REGULAR CALENDAR MOTION TO CONSIDER AMENDMENT # 1 BY DOE AS AMENDED PASSAGE ON THIRD CONSIDERATION", "FLOOR VOTE: LAY ON THE TABLE MOTION TO ADOPT AMEND# 3 BY Doe", "FLOOR VOTE: PREVIOUS QUESTION PASSAGE ON THIRD CONSIDERATION", "FLOOR VOTE: REREFER TO COMMITTEE PASSAGE ON THIRD CONSIDERATION"]) assert.ok(!isPassage(d), d);
});
test("members are matched to accounts by name with the party agreeing, or by their seat", () => {
  const acc = (tn_id, name, party, office, district) => ({ tn_id, name, party, office, district });
  const p = (people_id, first, last, party, district, nickname = "") => ({ people_id, first, last, party, district, nickname });
  const m = matchMembers([p(1, "Jody", "Barrett", "R", "HD-069"), p(2, "John", "Ray", "R", "HD-001"), p(3, "John", "Ray", "R", "HD-002"), p(4, "Ann", "Lee", "D", "SD-003"), p(5, "Charles", "Baum", "R", "HD-037", "Charlie")],
    [acc("a", "BARRETT, JOSEPH M.", "Republican", "House of Representatives", "69"), acc("b", "RAY, JOHN", "Republican", "Governor", null), acc("c", "LEE, ANN", "Republican", "Senate", "3"), acc("d", "BAUM, CHARLIE", "Republican", "House of Representatives", "37")]);
  assert.deepEqual([...m], [[1, ["a"]], [5, ["d"]]]); // two John Rays: neither; the other Ann Lee is in the other party
});

test("companies the state pays: exact names count, staff money into the company's own PAC does not", async () => {
  assert.equal(await names.build(), true);
  const d = await call("get /api/tn/paid");
  assert.deepEqual(d.rows.map((r) => r.name), ["ACME ROAD BUILDERS LLC", "Widget Works, Inc."]);
  assert.deepEqual([d.rows[1].given, d.rows[1].nearGifts, d.rows[1].last], [10, 0, ""]); // dated 5201: counted, but near nothing
  assert.deepEqual([d.rows[0].self, d.rows[0].staff, d.rows[0].people], [1000, 250, 1]);
  assert.deepEqual([d.rows[0].near, d.rows[0].nearGifts], [1250, 3]); // contract began 2025-04-01
  const c = await call("get /api/tn/paid/company", { query: { key: d.rows[0].key, days: "30" } });
  assert.deepEqual(c.list.map((g) => [g.date, g.near?.days ?? null]), [["2025-06-20", null], ["2025-03-20", 12], ["2025-03-01", null]]);
  assert.equal(c.near, 200);
  assert.deepEqual((await call("get /api/tn/paid", { query: { public: "1" } })).rows, []);
  assert.equal(paid.paidFor({ name: "DOE, JANE", employer: "ACME ROAD BUILDERS LLC", org: false }).how, "staff");
});
test("a looser match waits for approval, and can be ruled out or undone", async () => {
  const s = await call("get /api/tn/paid/names");
  const core = s.items.find((i) => i.name.startsWith("CORECARE")), stand = s.items.find((i) => i.name.startsWith("STAND"));
  assert.ok(core && stand, "both are suggested");
  assert.equal((await call("post /api/tn/paid/link", { body: { org: core.key, payee: core.matches[0].key, decision: "same" } })).code, 200);
  await call("post /api/tn/paid/link", { body: { org: stand.key, payee: stand.matches[0].key, decision: "different" } });
  assert.deepEqual((await call("get /api/tn/paid")).rows.map((r) => r.name).sort(), ["ACME ROAD BUILDERS LLC", "CORECARE OF TENNESSEE LLC", "Widget Works, Inc."]);
  assert.deepEqual((await call("get /api/tn/paid/names")).items.map((i) => i.name), []);
  // two names nothing connects
  const f = await call("get /api/tn/paid/find", { query: { q: "AT&T" } }), b = await call("get /api/tn/paid/find", { query: { q: "bellsouth" } });
  await call("post /api/tn/paid/link", { body: { org: f.orgs[0].key, payee: b.payees[0].key, decision: "same" } });
  assert.equal((await call("get /api/tn/paid")).rows.length, 4);
  // the state lists one company twice: approving both joins them, and the gift counts once
  const wid = (await call("get /api/tn/paid/find", { query: { q: "widget" } })).payees[0].key;
  await call("post /api/tn/paid/link", { body: { org: f.orgs[0].key, payee: wid, decision: "same" } });
  const joined = (await call("get /api/tn/paid")).rows.find((r) => r.names.length === 2);
  assert.deepEqual([joined.names.sort(), joined.contracts, joined.incentives, joined.given], [["BELLSOUTH TELECOMMUNICATIONS LLC", "Widget Works, Inc."], 1, 1, 910]);
  assert.equal((await call("get /api/tn/paid/company", { query: { key: b.payees[0].key } })).key, (await call("get /api/tn/paid/company", { query: { key: wid } })).key);
  for (const x of (await call("get /api/tn/paid/names")).decided) await call("post /api/tn/paid/link", { body: { org: x.org, payee: x.payee, decision: "undo" } });
  assert.equal((await call("get /api/tn/paid")).rows.length, 2);
  assert.equal((await call("post /api/tn/paid/link", { body: { org: "NOPE", payee: "NOPE", decision: "same" } })).code, 404);
});

test("no votes loaded is said plainly, and without a key nothing is asked", async () => {
  assert.equal((await call("get /api/tn/votes/bills")).code, 409);
  assert.equal(bills.memberOf("10"), null);
  const none = registerBills({ get: () => {}, post: () => {} }, { db, names, paid, settingGet, settingSet, dir: zips, fetcher: () => { throw new Error("asked"); }, key: () => "", background: false });
  none.sweep();
  assert.equal(none.status().key, false);
  assert.equal(none.status().running, false);
});
test("a session loads once, loads again when its file changes, and drops bills that are gone", async () => {
  await bills.sync();
  assert.equal(bills.status().error, null);
  assert.deepEqual(asked, ["getDatasetList", "getDataset"]);
  assert.deepEqual([bills.status().sessions[0].bills, bills.status().sessions[0].rolls], [2, 4]);
  await bills.sync();
  await call("post /api/tn/votes/load");
  assert.equal(asked.length, 2, "nothing is asked again before Sunday's files");
  assert.deepEqual([bills.status().waiting, bills.status().used, new Date(bills.status().next).toISOString()], [false, 2, "2026-12-20T17:00:00.000Z"]);
  time += 7 * DAY;
  assert.equal(bills.status().waiting, true);
  await bills.sync();
  assert.deepEqual(asked.slice(2), ["getDatasetList"], "the same hash is not downloaded again");
  time += 7 * DAY;
  reply = server("h2", files.filter(([n]) => !/HB0002|1003/.test(n)));
  await bills.sync();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ls_bill").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ls_roll WHERE bill_id = 101").get().n, 0);
  time += 7 * DAY;
  reply = server("h3", files);
  await bills.sync();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ls_bill").get().n, 2);
  assert.deepEqual(fs.readdirSync(zips), ["7-h3.zip"]); // only the newest file is kept
});
test("a file that was downloaded but not loaded is read from disk, not downloaded again", async () => {
  db.exec("DELETE FROM ls_session"); asked.length = 0;
  await bills.sync();
  assert.deepEqual([asked.length, bills.status().error, bills.status().sessions[0].bills], [0, null, 2]);
});
test("a member's newest seat is kept, and misfiled and voice votes do not decide a bill", async () => {
  const at = (y) => ({ session_id: y, session_name: `${y}`, year_start: y, year_end: y + 1, dataset_hash: "x" }), seat = (d) => [person(60, "Kim", "Mover", "R", d), bill(y0 += 1, "HB0009", "Moves")];
  let y0 = 900;
  await bills.store(at(2031), zipOf([...seat("SD-004"), roll(9001, 901, "2029-03-01", "FLOOR VOTE: Motion to Adopt", [[1, 1], [2, 2]]), roll(9002, 901, "2031-04-01", "FLOOR VOTE: PASSAGE ON THIRD CONSIDERATION", [[1, 1], [2, 2]]), roll(9003, 901, "2031-04-02", "(VOICE VOTE) FLOOR VOTE: MOTION TO CONCUR", [])]));
  await bills.store(at(2029), zipOf(seat("HD-001")));
  assert.equal(bills.members().people.get(60).district, "SD-004");
  assert.equal((await call("get /api/tn/votes/bills", { query: { session: "2031" } })).rows[0].votes[0].roll, 9002);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ls_roll WHERE roll_id = 9001").get().n, 0);
  await bills.store(at(2031), zipOf([bill(901, "HB0009", "Moves")])); // the bill stays, its votes were withdrawn
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ls_roll WHERE bill_id = 901").get().n, 0);
  db.exec("DELETE FROM ls_session WHERE session_id > 2000; DELETE FROM ls_bill WHERE session_id > 2000; DELETE FROM ls_roll WHERE session_id > 2000");
  await bills.store({ ...at(2025), session_id: 7, session_name: "114th", dataset_hash: "h3" }, zipOf(files));
});
test("the key never appears in an error", async () => {
  const was = reply;
  time += 7 * DAY;
  reply = async (url) => { throw new Error(`could not reach ${url}`); };
  await bills.sync();
  assert.ok(bills.status().error && !bills.status().error.includes("SECRETKEY"), bills.status().error);
});
test("after no answer LegiScan is left alone for an hour, after a refusal for a day, unless the key changes", async () => {
  const ok = server("h3", files);
  let n = 0;
  reply = async () => { n++; return { ok: true, json: async () => ({ status: "ERROR", alert: { message: "Invalid API key SECRETKEY" } }) }; };
  await bills.sync();
  assert.equal(n, 0, "still resting after the last test's failure");
  time += HOUR;
  await bills.sync();
  assert.equal(n, 1);
  assert.match(bills.status().error, /Invalid API key \(key\)/);
  time += 23 * HOUR;
  await bills.sync(); bills.sweep();
  assert.equal(n, 1);
  reply = ok; secret = "CORRECTED"; asked.length = 0;
  assert.equal(bills.status().error, null);
  await bills.sync();
  assert.deepEqual(asked, ["getDatasetList"]);
  assert.equal(bills.status().error, null);
  secret = "SECRETKEY";
});
test("LegiScan's limits: spacing, a monthly stop, and a damaged file fetched twice at most", async () => {
  const set = new Map(), at = [];
  let t = time, n = 0, answer = async () => ({ ok: true, json: async () => ({ status: "OK", datasetlist: [{ session_id: 8, session_name: "8th", dataset_hash: "z", access_key: "k" }], dataset: { zip: Buffer.from("not a zip").toString("base64") } }) });
  const scan = createLegiScan({ db, dir: path.join(dir, "other"), key: () => "K2", settingGet: (k) => set.get(k), settingSet: (k, v) => set.set(k, v), now: () => t, gap: 60, cap: 1000, fetcher: async () => { n++; at.push(performance.now()); return answer(); } });
  const [s] = await scan.sessions();
  await assert.rejects(scan.dataset(s), /arrived damaged\./);
  assert.ok(at[1] - at[0] >= 55, `${at[1] - at[0]} ms apart`);
  await assert.rejects(scan.dataset(s), /arrived damaged\./);
  await assert.rejects(scan.dataset(s), /leaving it for a week/);
  assert.equal(n, 3);
  t += 8 * DAY;
  await assert.rejects(scan.dataset(s), /arrived damaged\./);
  assert.equal(n, 4);
  const month = new Date(t).toISOString().slice(0, 7);
  db.prepare("INSERT OR REPLACE INTO ls_ask VALUES (?, 'getDataset', 1000)").run(month);
  await assert.rejects(scan.dataset(s), /its own limit/);
  assert.equal(n, 4);
  // across both clock changes, a Sunday noon stays a Sunday noon in Tennessee's and LegiScan's week
  assert.deepEqual(["2027-03-14T15:59:00Z", "2027-03-14T16:00:00Z", "2027-11-07T16:59:00Z", "2027-11-07T17:00:00Z"].map((x) => new Date(filesSince(Date.parse(x))).toISOString().slice(0, 13)), ["2027-03-07T17", "2027-03-14T16", "2027-10-31T16", "2027-11-07T17"]);
});
test("gifts around a vote: by side, before and after, only to members who voted", async () => {
  const l = await call("get /api/tn/votes/bills", { query: { days: "90" } });
  assert.deepEqual(l.rows.map((r) => r.number).sort(), ["HB0001", "HB0002"]);
  const r1 = l.rows.find((r) => r.number === "HB0001");
  assert.equal(r1.votes[0].roll, 1001); // passage, not the committee or the later motion
  // before 10 April: Alice 1000+200+700+25, Bob 800+900; after: Bob 50
  assert.deepEqual([r1.before, r1.after, r1.paidBefore, r1.paidAfter, r1.contested], [3625, 50, 1200, 50, true]);
  const b = await call("get /api/tn/votes/bill", { query: { id: "100", days: "90" } });
  assert.equal(b.roll, 1001);
  assert.deepEqual([b.totals.yea.before, b.totals.nay.before, b.totals.nay.after, b.totals.yea.matched, b.totals.nay.matched], [1925, 1700, 50, 1, 1]);
  const d = b.donors.find((x) => x.name === "DOE, JANE");
  assert.deepEqual([d.before, d.after, d.yea, d.nay, d.closest, d.paid.name], [200, 50, 200, 50, -21, "ACME ROAD BUILDERS LLC"]);
  assert.deepEqual((await call("get /api/tn/votes/bill", { query: { id: "100", days: "90", only: "paid" } })).donors.map((x) => x.name).sort(), ["ACME ROAD BUILDERS, LLC, TENNESSEE PAC", "DOE, JANE"]);
  assert.equal((await call("get /api/tn/votes/bill", { query: { id: "100", days: "30" } })).totals.nay.before, 0);
});
test("filters find a bill by number, companion and subject", async () => {
  const find = async (query) => (await call("get /api/tn/votes/bills", { query })).rows.map((r) => r.number);
  assert.deepEqual(await find({ q: "hb1" }), ["HB0001"]);
  assert.deepEqual((await find({ q: "SB2" })).length, 2);
  assert.deepEqual(await find({ q: "road" }), ["HB0001"]);
  assert.deepEqual(await find({ subject: "Highways" }), ["HB0001"]);
  assert.deepEqual(await find({ contested: "1" }), ["HB0001"]);
});
test("one donor's gifts and the bills their recipients decided", async () => {
  const d = await call("get /api/tn/votes/donor", { query: { dk: jane, days: "90" } });
  assert.deepEqual([d.gifts, d.total, d.recipients.length], [2, 250, 2]);
  const h = d.rows.find((r) => r.number === "HB0001");
  assert.deepEqual([h.yea, h.nay, h.before, h.after], [200, 50, 200, 50]);
  assert.equal((await call("get /api/tn/votes/donor", { query: { dk: jane, days: "90", contested: "1" } })).rows.length, 1);
  assert.equal((await call("get /api/tn/votes/donor", { query: { dk: jane, days: "90", rid: "10" } })).total, 200);
  assert.deepEqual(bills.giftsToMembers(jane), { gifts: 2, total: 250, members: 2, dk: jane });
  assert.equal(bills.memberOf("10"), 1);
});

// ---- the bill tracker: follow a bill, its sponsors' money, its moves, and the daily list ----
const tracked = { asked: [], alerts: [], routes: {} };
const app2 = { get: (p, f) => { tracked.routes[`get ${p}`] = f; }, post: (p, f) => { tracked.routes[`post ${p}`] = f; } };
const call2 = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await tracked.routes[r]({ query, body }, res); return { code, ...out }; };
const step = (date, action, importance = 0, chamber = "H") => ({ date, action, chamber, importance });
const tracker115 = { session_id: 30, session_name: "115th", year_start: 2027, year_end: 2028, dataset_hash: "t1" };
const hb5 = (history, extra = {}) => [`TN/y/bill/HB0005.json`, { bill: { bill_id: 300, bill_number: "HB0005", change_hash: "c1", title: "AN ACT about bridges", description: "Requires a yearly count of bridges.", status: 1, status_date: "2027-01-14", url: "u", state_link: "s", subjects: [], sasts: [{ type_id: 1, sast_bill_number: "SB0007" }],
  committee: { committee_id: 5, chamber: "H", name: "Transportation" }, referrals: [{ date: "2027-01-20", chamber: "H", name: "Transportation" }], history,
  sponsors: [{ people_id: 1, sponsor_type_id: 1, sponsor_order: 1 }, { people_id: 2, sponsor_type_id: 2, sponsor_order: 2 }], votes: [], ...extra } }];
let trackerReply = async () => { throw new Error("nothing should be asked"); };
const tracker = registerBills(app2, { db, names, paid, settingGet, settingSet, dir: zips, now: () => time, gap: 0, key: () => "TRACKERKEY", background: false, alertAdd: (a) => tracked.alerts.push(...a),
  fetcher: async (url) => { const q = new URL(url).searchParams; tracked.asked.push(q.get("op")); return { ok: true, json: async () => trackerReply(q) }; },
  lobbyIndex: async () => ({ employers: new Map([["x", { id: "77", name: "ACME ROAD BUILDERS LLC" }]]), people: new Map([["SMITH|SAM", [{ id: "9", name: "Sam Smith" }]]]), year: "2027" }) });

test("the tracker: a bill's sponsors, committee and steps, and who funds its sponsors", async () => {
  time = Date.parse("2027-01-25T15:00:00Z");
  await tracker.store(tracker115, zipOf([person(1, "Alice", "Voter", "R", "HD-007"), person(2, "Bob", "Nay", "D", "HD-008"), hb5([step("2027-01-14", "Filed for introduction", 1), step("2027-01-20", "Assigned to s/c Transportation Subcommittee")])]));
  const list = await call2("get /api/tn/bills", { query: {} });
  assert.deepEqual([list.session, list.total, list.status.live.name], [30, 1, "115th"], "the sitting session is the one shown");
  const r = list.rows[0];
  assert.deepEqual([r.number, r.statusText, r.committee, r.lastAction, r.lastActionDate, r.sponsors.map((s) => s.name), r.cosponsors, r.followed], ["HB0005", "Introduced", "House Transportation", "Assigned to s/c Transportation Subcommittee", "2027-01-20", ["Alice Voter"], 1, false]);
  assert.deepEqual((await call2("get /api/tn/bills", { query: { q: "hb 5" } })).total, 1);
  assert.deepEqual((await call2("get /api/tn/bills", { query: { q: "bridges yearly" } })).total, 1);
  assert.deepEqual((await call2("get /api/tn/bills", { query: { sponsor: "2" } })).rows.map((x) => x.number), ["HB0005"]);
  assert.deepEqual((await call2("get /api/tn/bills", { query: { committee: "Senate Finance" } })).total, 0);

  const b = await call2("get /api/tn/bills/bill", { query: { id: "300" } });
  assert.deepEqual([b.number, b.committee, b.fundersFrom, b.fundersOf, b.history.length, b.history[0].major, b.referrals[0].name, b.same[0].number], ["HB0005", "House Transportation", "2025-01-01", 1, 2, true, "Transportation", "SB0007"]);
  const [alice, bob] = b.sponsors;
  assert.deepEqual([alice.kind, alice.accounts, alice.candidate, alice.raised, alice.top[0].total], ["primary", ["10"], "VOTER, ALICE M.", 1925, 1000]);
  assert.deepEqual([bob.kind, bob.raised], ["co", null], "a co-sponsor's money is added only when everyone who signed on is asked for");
  assert.equal(b.funders[0].total, 1000);
  assert.deepEqual(b.funders.find((x) => /SMITH/.test(x.name)).lobbyist, { id: "9", name: "Sam Smith", possible: true }, "a name that matches a registered lobbyist is only possible");
  const all = await call2("get /api/tn/bills/bill", { query: { id: "300", who: "all" } });
  assert.deepEqual([all.fundersOf, all.sponsors[1].raised], [2, 1750]);
  assert.equal((await call2("get /api/tn/bills/bill", { query: { id: "1" } })).code, 404);
  assert.deepEqual([tracker.billByNumber("hb5").number, tracker.billByNumber("HB 0999")], ["HB0005", null]);
});

test("following a bill: what it has done so far is not news, each later step is a move", async () => {
  assert.equal((await call2("post /api/tn/bills/follow", { body: { id: 300 } })).following, true);
  let mine = (await call2("get /api/tn/bills/following")).rows;
  assert.deepEqual([mine.length, mine[0].number, mine[0].moves, tracked.alerts.length], [1, "HB0005", [], 0]);
  time += 7 * DAY;
  await tracker.store({ ...tracker115, dataset_hash: "t2" }, zipOf([hb5([step("2027-01-14", "Filed for introduction", 1), step("2027-01-20", "Assigned to s/c Transportation Subcommittee"), step("2027-01-28", "Rec. for pass by s/c ref. to Transportation Committee", 1)], { change_hash: "c2" })]));
  mine = (await call2("get /api/tn/bills/following")).rows;
  assert.deepEqual(mine[0].moves.map((m) => [m.date, m.action]), [["2027-01-28", "Rec. for pass by s/c ref. to Transportation Committee"]]);
  assert.deepEqual(tracked.alerts.map((a) => [a.kind, a.subject, a.detail]), [["bill", "HB0005", "Rec. for pass by s/c ref. to Transportation Committee (2027-01-28)"]]);
  assert.deepEqual(tracker.movesSince(time - HOUR).map((m) => m.number), ["HB0005"]);
  await call2("post /api/tn/bills/seen");
  assert.deepEqual((await call2("get /api/tn/bills/following")).rows[0].moves, [], "seen steps are not shown as new again");
  assert.equal((await call2("get /api/tn/bills/bill", { query: { id: "300" } })).moves.length, 1, "the bill's own page keeps them");
});

test("the daily list brings new bills, and asks about a followed bill only when it changed", async () => {
  const master = (hash) => ({ status: "OK", masterlist: { session: { session_id: 30 }, 0: { bill_id: 300, number: "HB0005", change_hash: hash, status: 1, status_date: "2027-01-14", last_action: "Placed on cal. Transportation Committee", last_action_date: "2027-02-02", title: "AN ACT about bridges", description: "Requires a yearly count of bridges." },
    1: { bill_id: 301, number: "HB0006", change_hash: "n1", status: 1, status_date: "2027-02-01", last_action: "Filed for introduction", last_action_date: "2027-02-01", title: "AN ACT about ferries", description: "Counts ferries." } } });
  const full = hb5([step("2027-01-14", "Filed for introduction", 1), step("2027-01-20", "Assigned to s/c Transportation Subcommittee"), step("2027-01-28", "Rec. for pass by s/c ref. to Transportation Committee", 1), step("2027-02-02", "Placed on cal. Transportation Committee")], { change_hash: "c3", votes: [{ roll_call_id: 3001 }] })[1].bill;
  trackerReply = async (q) => (q.get("op") === "getMasterList" ? master("c3") : q.get("op") === "getBill" ? { status: "OK", bill: full } : { status: "OK", roll_call: { roll_call_id: 3001, bill_id: 300, date: "2027-01-28", desc: "House Transportation Subcommittee: recommended for passage", chamber: "H", yea: 5, nay: 2, nv: 0, absent: 0, passed: 1, votes: [{ people_id: 1, vote_id: 1 }, { people_id: 2, vote_id: 2 }] } });
  time += 2 * DAY; tracked.asked.length = 0; tracked.alerts.length = 0;
  assert.deepEqual(await tracker.check(), { added: 1, moved: 1, asked: 2 });
  assert.deepEqual(tracked.asked, ["getMasterList", "getBill", "getRollCall"]);
  assert.deepEqual(tracked.alerts.map((a) => a.detail), ["Placed on cal. Transportation Committee (2027-02-02)"]);
  const list = (await call2("get /api/tn/bills", { query: {} })).rows;
  assert.deepEqual(list.map((r) => [r.number, r.listed, r.sponsors.length, r.votes]), [["HB0005", false, 1, 1], ["HB0006", true, 0, 0]]);
  assert.equal(await tracker.check(), null, "once a day");
  time += 21 * HOUR; trackerReply = async (q) => (q.get("op") === "getMasterList" ? master("c3") : (() => { throw new Error("an unchanged bill is not asked for"); })());
  assert.deepEqual(await tracker.check(), { added: 0, moved: 0, asked: 0 });
  assert.deepEqual(tracked.asked, ["getMasterList", "getBill", "getRollCall", "getMasterList"]);
  // the next weekly file was made before HB0006 was filed: the bill stays
  await tracker.store({ ...tracker115, dataset_hash: "t3" }, zipOf([hb5(full.history, { change_hash: "c3" })]));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ls_bill WHERE bill_id = 301").get().n, 1);
  await call2("post /api/tn/bills/daily", { body: { on: false } });
  time += 2 * DAY;
  assert.equal(await tracker.check(), null, "switched off");
  await call2("post /api/tn/bills/daily", { body: { on: true } });
  assert.equal((await call2("post /api/tn/bills/follow", { body: { id: 300, on: false } })).following, false);
  assert.deepEqual([(await call2("get /api/tn/bills/following")).rows.length, db.prepare("SELECT COUNT(*) n FROM ls_move").get().n], [0, 0]);
});
