import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-flows-"));
process.env.DATA_DIR = dir;
const { rawDb, settingGet, settingSet } = await import("../server/db.js");
const { createNames } = await import("../server/names.js");
const { ofOrg, ofPerson, NO_JOB, NOT_GIVEN, SELF, UNSORTED } = await import("../server/industry.js");
const { purposeOf, pacKinds, cycleOf, registerFlows } = await import("../server/flows.js");
const { createFecTables, loadSpend, loadIe, earmarks, csvLine, dmy } = await import("../server/fecfiles.js");
const { filingText, newFilings } = await import("../server/filings.js");
const { sameOrg } = await import("../server/paid.js");
const { registerStatehouse } = await import("../server/statehouse.js");

const db = rawDb(), names = createNames({ db, dataDir: dir });
after(() => { names.close(); try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(names.dir, { recursive: true, force: true }); } catch { /* temp */ } });
const routes = {}, app = { get: (p, f) => { routes[`get ${p}`] = f; }, post: (p, f) => { routes[`post ${p}`] = f; } };
const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body }, res); return { code, ...out }; };
registerStatehouse({ get: () => {}, post: () => {} }, { normalizeEmployerName: (x) => x });
createFecTables(db);

const ent = db.prepare("INSERT INTO tn_entity (tn_id, year, kind, name, party, office, district, officers, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)");
ent.run("10", "2026", "candidate", "DOE, JANE Q.", "Republican", "Senate", "07", null);
ent.run("11", "2026", "candidate", "SPEAKER, SAM", "Republican", "House of Representatives", "08", null);
ent.run("20", "", "pac", "SAMPAC", null, "PAC", null, "SAMUEL SPEAKER,  AL TREASURER");
ent.run("21", "", "pac", "HOUSE MAJORITY CAUCUS", null, "PAC", null, "");
ent.run("22", "", "pac", "ACME HOSPITAL PAC", null, "PAC", null, "SAMUEL SPEAKER"); // its treasurer ran once; still a hospital's PAC
const row = db.prepare("INSERT INTO contributions (source, sub_id, kind, donor_key, donor_name, employer, occupation, city, state, zip, entity_type, recipient_id, date, cycle, amount, memo, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'TN', ?, ?, ?, ?, ?, ?, 0, 1, 1)");
let n = 0;
const give = (to, name, amount, { employer = null, job = null, city = null, zip = null, date = "2026-03-01", src = "tn", type = null } = {}) => row.run(src, `g${++n}`, "contribution", `${name.replace(/[^A-Z ]/g, " ").replace(/\s+/g, " ").trim()}|TN`, name, employer, job, city, zip, type, to, date, "2026", amount);
// SAMPAC is filled 3:1 by a brewer and the caucus; the caucus entirely by a bank
give("20", "BIG BREWING COMPANY", 750, { zip: "37203" }); give("20", "HOUSE MAJORITY CAUCUS", 250); give("21", "FIRST BANK OF TENNESSEE", 1000, { zip: "37010" }); // the brewer gives from Davidson County, the bank from Bedford
give("10", "SAMPAC", 1000); give("10", "ACME HOSPITAL PAC", 500);
give("10", "LAW, LEE", 100, { employer: "Self", job: "Attorney" }); give("10", "REST, RAY", 60, { employer: "Retired" });
give("10", "HALL, HOLLY", 40, { employer: "City Consulting", job: "Lobbyist", city: "Nashville", zip: "37201" }); give("10", "SMITH, JOHN", 30, { employer: "Farm", city: "Nashville", zip: "37999" });
db.prepare("INSERT INTO tn_report_detail (report_id, tn_id, expend_json, fetched_at) VALUES ('500', '10', ?, 1)").run(JSON.stringify([{ name: "AD SHOP LLC", purpose: "TV ADVERTISING", amount: 900 }, { name: "FRIENDS OF X", purpose: "CONTRIBUTION", amount: 100 }]));
for (const [i, p, a] of [[0, "AD SHOP LLC", 900], [1, "FRIENDS OF X", 100]]) row.run("tn", `500:e${i}`, "disbursement", `${p}|TN`, p, null, null, null, null, null, "10", "2026-04-01", "2026", a);
for (const [id, name, last, first, zip] of [["1", "Holly Hall", "HALL", "HOLLY", "37201"], ["2", "John Smith", "SMITH", "JOHN", "37203"]]) db.prepare("INSERT INTO tn_lobbyist (lobbyist_id, name, last, first, city, state, zip, fetched_at) VALUES (?, ?, ?, ?, 'Nashville', 'TN', ?, 1)").run(id, name, last, first, zip);
db.prepare("INSERT INTO fec_candidate (cand_id, name, state, office, district, pcc, first_seen, fetched_at) VALUES ('H6TN07001', 'RIVER, ROSE', 'TN', 'H', '07', 'C00000001', 1, 1)").run();
for (const [id, name, d, st] of [["C00000001", "RIVER FOR CONGRESS", "P", "TN"], ["C00000002", "RIVER SHARED FUND", "J", "TN"], ["C00000003", "LOUD VOICES PAC", "U", "VA"]]) db.prepare("INSERT INTO fec_committee (cmte_id, name, designation, state, cand_id, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, 1, 1)").run(id, name, d, st, d === "P" ? "H6TN07001" : null);
give("C00000001", "RIVER SHARED FUND", 9000, { src: "fec", type: "PAC" }); give("C00000001", "SECOND BANK", 20000, { src: "fec", type: "ORG" }); give("C00000001", "RIVER, ROSE", 400, { src: "fec", type: "CAN" }); give("C00000001", "WINRED", 5000, { src: "fec", type: "PAC" });
give("C00000001", "GRANT, GAIL", 250, { src: "fec", type: "IND", employer: "Mercy Hospital", date: "2026-05-02" });

// which county each ZIP code lies in, as the Census list gives it (a made-up short list): Holly Hall's is Davidson's; John Smith's is on no list
settingSet("tnZipCounty", JSON.stringify({ 37201: "037", 37203: "037", 37010: "003" }));
const of = async function* (lines) { yield* lines; };
test("organizations and people are sorted by what they do, and an unknown name is left unsorted", () => {
  for (const [name, want] of [["TENNESSEE HOSPITALITY PAC", "Retail, food and hotels"], ["TENNESSEE EDUC ASSN FUND FOR CHILDREN", "Labor unions"], ["FARMERS EMPLOYEE & AGENTS PAC", "Finance and insurance"], ["INT'L BROTHERHOOD OF ELECTRICAL WORKERS", "Labor unions"], ["SENATE REPUBLICAN CAUCUS", "Politicians, parties and caucuses"], ["XYZZY PAC", UNSORTED], ["XYZZY GOOD GOVERNMENT PAC", UNSORTED]]) assert.equal(ofOrg(name), want, name);
  assert.deepEqual([ofPerson("Self", "Attorney"), ofPerson("RETIRED", "Teacher"), ofPerson("Retired", "Retired"), ofPerson("", "BEST EFFORT"), ofPerson("SELF", "BUSINESS OWNER"), ofPerson("ACME", "WIDGETEER")], ["Law and lobbying", "Education", NO_JOB, NOT_GIVEN, SELF, UNSORTED]);
});
test("a payment is sorted by its purpose", () => {
  for (const [p, want] of [["DIGITAL FUNDRAISING CONSULTING", "Digital, phone and text"], ["MEDIA PLACEMENT", "Ads and media"], ["NON -TENN", "Transfers, refunds and loans"], ["DIRECT MAIL", "Mail, printing and signs"], ["CONTRIBUTION", "Gifts to campaigns and groups"], ["", "Other or not described"]]) assert.equal(purposeOf(p), want, p);
  assert.equal(purposeOf("", "WINRED TECHNICAL SERVICES"), "Office, fees and software");
  assert.deepEqual([cycleOf("2025-02-01"), cycleOf("5201-01-01", "2024"), cycleOf("", "")], ["2026", "2024", ""]);
});
test("whose PAC it is comes from its officers, unless the name says what it is", () => {
  const k = pacKinds([{ id: "a", name: "SAMPAC", officers: "SAMUEL SPEAKER" }, { id: "b", name: "ACME HOSPITAL PAC", officers: "SAMUEL SPEAKER" }, { id: "c", name: "SMITH CO. DEMOCRATS", officers: "" }, { id: "d", name: "SPEAKER PAC", officers: "" }, { id: "e", name: "ZZZ PAC", officers: "NO ONE" }], [{ id: "11", name: "SPEAKER, SAM" }]);
  assert.deepEqual([...k.values()].map((x) => x.kind), ["politician", "interest", "party", "politician", "unsorted"]);
});
test("the FEC's spending, outside-spending and platform files load, and a second load replaces the first", async () => {
  const pay = (id, cm, memo = "") => [cm, "N", "2026", "Q1", "1", "17", "F3", "SB", "AD SHOP", "X", "TN", "37000", "03/05/2026", "100.50", "P", "TV ADS", "", "", memo, "", "ORG", id, "9", "t", "", ""].join("|"), filler = Array.from({ length: 1000 }, (_, i) => pay(`z${i}`, "C99999999"));
  for (let i = 0; i < 2; i++) assert.deepEqual(await loadSpend(db, "2026", of([pay("1", "C00000001"), pay("2", "C00000001", "X"), ...filler]), new Set(["C00000001"])), { scanned: 1002, kept: 2 });
  assert.equal(db.prepare("SELECT date FROM fec_spend WHERE sub_id = '1'").get().date, "2026-03-05");
  await assert.rejects(loadSpend(db, "2026", of(["bad"]), new Set()), /only 0 rows/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fec_spend").get().n, 2, "a bad file leaves the old rows alone");
  assert.deepEqual([csvLine('"a, ""b""",c'), dmy("16-MAY-26")], [['a, "b"', "c"], "2026-05-16"]);
  const head = "cand_id,cand_name,spe_id,spe_nam,can_office_state,can_office_dis,can_office,cand_pty_aff,exp_amo,exp_date,sup_opp,pur,pay,file_num,tran_id,receipt_dat,prev_file_num,dissem_dt";
  const ie = (amt, file, prev = "", side = "O", tran = "T1", st = "TN") => `"H6TN07001","RIVER, ROSE","C00000003","LOUD VOICES PAC","${st}","07","H","X","${amt}","01-MAY-26","${side}","Mail","Printer","${file}","${tran}","02-MAY-26","${prev}",""`;
  assert.deepEqual(await loadIe(db, "2026", of([head, ie(500, 10), ie(700, 11, 10), ie(40, 12, "", "S", "T2"), ie(40, 12, "", "S", "T2", "VA")]), () => "VA"), { scanned: 4, kept: 2, dropped: 1 });
  const e = earmarks(db, "2026", new Set(["C00000001"]), (nm, st) => `${nm.replace(/[^A-Z ]/g, " ").replace(/\s+/g, " ").trim()}|${st}`, (s) => `${s.slice(4)}-${s.slice(0, 2)}-${s.slice(2, 4)}`);
  const gift = (id, from, type, amt, to, note, st = "TN", nm = "GRANT, GAIL") => [from, "N", "Q1", "P", "1", type, "IND", nm, "X", st, "37000", "", "", "05022026", String(amt), to, "t", "9", "", note, id];
  for (const g of [gift("a", "C00694323", "24T", 250, "C00000001", ""), gift("b", "C00401224", "15", 20, "", "EARMARKED FOR RIVER FOR CONGRESS (C00000001)"), gift("c", "C00401224", "15", 1, "", "CONTRIBUTION TO ACTBLUE"), gift("d", "C00694323", "22Y", 50, "C00000001", ""), gift("e", "C00694323", "24T", 75, "C00000001", "", "VA", "AWAY, ANN")]) assert.equal(e.add(g), true);
  assert.equal(e.add(gift("f", "C00000001", "15", 5, "", "")), false, "other committees' rows are not touched");
  assert.equal(e.save().kept, 3);
  assert.deepEqual(db.prepare("SELECT sub_id id, platform p, amount a, also FROM fec_earmark ORDER BY sub_id").all().map((r) => [r.id, r.p, r.a, r.also]), [["a", "WinRed", 250, 1], ["b", "ActBlue", 20, 0], ["d", "WinRed", -50, 0]]);
  assert.equal(db.prepare("SELECT amount a FROM fec_earmark_state WHERE state = 'VA'").get().a, 75);
});
test("the index builds, and a PAC's money is traced through another PAC to where it started", async () => {
  registerFlows(app, { db, names, settingGet });
  assert.equal((await call("get /api/tn/flow/industries")).code, 503, "said plainly before the index is there");
  assert.equal(await names.build(), true);
  const b = await call("post /api/tn/flow/behind", { body: { rids: ["10"], cycle: "2026" } });
  assert.deepEqual([b.traced, b.untraced], [1000, 0]); // the hospital's own PAC is an answer in itself
  assert.deepEqual(b.sources.map((s) => [s.name, s.total, s.via]), [["BIG BREWING COMPANY", 750, ["SAMPAC"]], ["FIRST BANK OF TENNESSEE", 250, ["SAMPAC", "HOUSE MAJORITY CAUCUS"]]]);
  const p = await call("get /api/tn/flow/pac", { query: { id: "20" } });
  assert.deepEqual([p.pac.kind, p.pac.who, p.pac.got, p.pac.gave, p.loaded], ["politician", "SPEAKER, SAM", 1000, 1000, false]);
});
test("industries add up, and moving a name counts at once and can be undone", async () => {
  const get = async () => Object.fromEntries((await call("get /api/tn/flow/industries", { query: { src: "tn" } })).industries.map((i) => [i.industry, i.total]));
  assert.deepEqual(await get(), { "Health care": 500, "Law and lobbying": 100, "Consulting and marketing": 40, "Farming and forestry": 30, "Politicians, parties and caucuses": 1000, [NO_JOB]: 60 });
  const o = (await call("get /api/tn/flow/industry", { query: { name: "Health care", src: "tn" } })).orgs[0];
  assert.equal((await call("post /api/tn/flow/industry", { body: { key: o.key, name: o.name, industry: "Nonsense" } })).code, 400);
  await call("post /api/tn/flow/industry", { body: { key: o.key, name: o.name, industry: "Education" } });
  assert.equal((await get()).Education, 500);
  await call("post /api/tn/flow/industry", { body: { key: o.key, industry: "" } });
  assert.equal((await get())["Health care"], 500);
  const f = (await call("get /api/tn/flow/industries", { query: { src: "fec" } })).industries.map((i) => [i.industry, i.total]);
  assert.deepEqual(f, [["Health care", 250], ["Interest, refunds and other income", 20000], ["Joint fundraising committees", 9000], ["The candidate’s own money", 400]]); // and WinRed's own line is left out
});
test("the Money pages narrow to the giver's county, by the ZIP code on the gift, and say what they left out", async () => {
  // by industry: of the gifts to state candidates, only Holly Hall's carries a Davidson ZIP code
  const all = await call("get /api/tn/flow/industries", { query: { src: "tn", cycle: "2026" } }), dav = await call("get /api/tn/flow/industries", { query: { src: "tn", cycle: "2026", counties: "Davidson" } });
  assert.equal(all.place, null);
  assert.deepEqual([dav.total, dav.place.counties, dav.place.total, dav.place.n, dav.place.elsewhere.total, dav.place.outside.total], [40, ["Davidson"], 40, 1, 0, 0]);
  assert.equal(dav.place.total + dav.place.noZip.total, all.total, "shown and left out add up to the whole");
  assert.ok(dav.place.noZip.n >= 5, "a gift with no ZIP code, or a ZIP code on no list, is left out and counted as such, never placed by guess");
  const one = await call("get /api/tn/flow/industry", { query: { name: dav.industries[0].industry, src: "tn", cycle: "2026", counties: "Davidson" } });
  assert.deepEqual([one.total, one.place.total], [40, 40]);
  assert.equal((await call("get /api/tn/flow/industries", { query: { src: "tn", cycle: "2026", counties: "Bedford" } })).total, 0, "nobody in Bedford gave to a candidate directly");
  // PACs: what each took in from givers there; a PAC nobody there gave to is not listed
  const pacs = await call("get /api/tn/flow/pacs", { query: { cycle: "2026", counties: "Davidson" } });
  assert.deepEqual([pacs.rows.map((p) => [p.name, p.got]), pacs.place.total, pacs.place.elsewhere, pacs.place.noZip], [[["SAMPAC", 750]], 750, { total: 1000, n: 1 }, { total: 250, n: 1 }]);
  assert.deepEqual([Object.values(pacs.counts).reduce((a, b) => a + b, 0), Object.values((await call("get /api/tn/flow/pacs", { query: { cycle: "2026" } })).counts).reduce((a, b) => a + b, 0)], [1, 3], "the count on each kind's tab is of the PACs listed, not of every PAC");
  const pac = await call("get /api/tn/flow/pac", { query: { id: "20", cycle: "2026", counties: "Davidson" } });
  assert.deepEqual([pac.donors.map((x) => [x.name, x.total]), pac.pac.got, pac.place.noZip.total], [[["BIG BREWING COMPANY", 750]], 750, 250]);
  assert.equal((await call("get /api/tn/flow/pac", { query: { id: "20", cycle: "2026" } })).pac.got, 1000, "all of Tennessee: the PAC's whole intake, as before");
  // donor to PAC to candidate: each donor's share, cut down to the part given from the place. The bank's money
  // reached the candidate through the caucus and then SAMPAC, and is still the bank's county's.
  const t = async (counties) => { const x = await call("get /api/tn/flow/through", { query: { cycle: "2026", counties } }); return [x.total, x.place?.whole ?? null, x.sources.filter((y) => !y.plain).map((y) => [y.name, y.total])]; };
  assert.deepEqual(await t("Davidson"), [750, 1000, [["BIG BREWING COMPANY", 750]]]);
  assert.deepEqual(await t("Bedford"), [250, 1000, [["FIRST BANK OF TENNESSEE", 250]]]);
  assert.deepEqual((await t("Davidson|Bedford")).slice(0, 2), [1000, 1000]);
  assert.deepEqual((await t("Anderson")).slice(0, 2), [0, 1000], "nobody there gave: nothing, not a guess");
  assert.equal((await call("get /api/tn/flow/through", { query: { cycle: "2026" } })).place, null);
});
test("spending leaves money passed on out of the list of firms", async () => {
  const s = await call("get /api/tn/flow/spending", { query: { cycle: "2026" } });
  assert.deepEqual(s.payees.map((p) => [p.name, p.total, p.clients]), [["AD SHOP LLC", 1000.5, 2]]); // the memo line is not counted
  assert.equal((await call("get /api/tn/flow/payee", { query: { key: s.payees[0].key } })).clients.length, 2);
  assert.equal((await call("post /api/tn/flow/campaign", { body: { state: ["10"], federal: ["C00000001"], cycle: "2026" } })).from.length, 7);
});
test("outside spending keeps for and against apart, and platforms show the campaign", async () => {
  const d = await call("get /api/tn/flow/outside");
  assert.deepEqual([d.races.length, d.races[0].support, d.races[0].oppose], [1, 40, 700]);
  const p = await call("get /api/tn/flow/platform", { query: { id: "C00000001", cycle: "2026" } });
  assert.deepEqual([p.total, p.also, p.states.length], [220, 1, 2]);
});
test("a lobbyist is counted on their job or ZIP code; a shared name waits", async () => {
  const c = await call("get /api/tn/flow/lobbyists"), w = await call("get /api/tn/flow/lobbyists", { query: { view: "waiting" } });
  assert.deepEqual([c.people.map((p) => p.name), w.waiting.map((x) => x.name)], [["Holly Hall"], ["SMITH, JOHN"]]);
  const x = w.waiting[0];
  await call("post /api/tn/flow/lobbyist", { body: { lid: x.lid, dk: x.dk, decision: "same" } });
  assert.equal((await call("get /api/tn/flow/lobbyists")).people.length, 2);
  await call("post /api/tn/flow/lobbyist", { body: { lid: x.lid, dk: x.dk, decision: "undo" } });
  assert.equal((await call("get /api/tn/flow/lobbyists")).people.length, 1);
});
test("a first look at a campaign's filings is not news; the next one is", () => {
  const f = [{ file_number: 2, form_type: "F6" }, { file_number: 1, form_type: "F3", document_description: "OCTOBER QUARTERLY 2026", total_receipts: 1500.4, cash_on_hand_end_period: 20, amendment_indicator: "N" }];
  const a = newFilings(f, null);
  assert.deepEqual(a, { news: [], remember: "2,1" });
  assert.deepEqual(newFilings([{ file_number: 3, form_type: "F3", amendment_indicator: "A", document_description: "PRE-GENERAL 2026" }, ...f], a.remember).news.map((x) => x.detail), ["Corrected its Pre-General 2026 report"]);
  assert.equal(filingText(f[1]), "Filed its October Quarterly 2026 report: raised $1,500, $20 on hand");
});
test("one organization's spellings share a key within a state, and its PAC is not the company", () => {
  const k = (name, state = "DC") => sameOrg({ name, state });
  assert.equal(k("THE ACME, INC. POLITICAL ACTION COMMITTEE"), k("ACME INC PAC"));
  assert.notEqual(k("ACME PAINTS"), k("ACME PAINTS PAC"));
  assert.notEqual(k("ACME PAINTS"), k("ACME PAINTS", "GA"));
  assert.equal(k("DOE, JANE"), null);
});
