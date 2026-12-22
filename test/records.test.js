// Records requests: the letter, the state's list of county election commissions, a spreadsheet of contacts, and the
// choices kept for each county. Names here are invented; the app itself never sends anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-records-"));
process.env.DATA_DIR = dir;
const { rawDb, settingGet, settingSet } = await import("../server/db.js");
const { TN_COUNTIES } = await import("../server/counties.js");
const { xlsxRows } = await import("../server/xlsx.js");
const { SUBJECT, LETTER, greetingName, letterFor, parseCommissions, parseContactSheet, parseContactLines, CHECKS, registerRecords, COMMISSIONS_URL } = await import("../server/records.js");
await import("../server/local.js").then((m) => m.registerLocal(new Proxy({}, { get: () => () => {} }))); // makes the tables the page reads

const block = (county, admin, email) => `<table id='data'><tr><td colspan="2"><div class="title">${county}</div></td></tr><tr><td><strong>Administrator:</strong></td><td>${admin}</td></tr>
  <tr><td><strong>Address:</strong></td><td>100 Made Up Street<br/> Courthouse Room 2 <br/> Nowhere<br/> 37000 <br/></td></tr><tr><td><strong>Phone: </strong></td><td>555.0100</td></tr>
  <tr><td><strong>Email: </strong></td><td><a href='mailto:${email}'>${email}</a></td></tr><tr><td><strong>Absentee Info and <br/>By-Mail Requests: </strong></td><td><a href='mailto:other@example.org'>other@example.org</a></td></tr></table>`;

test("the letter is the one asked for, filled in for the county and the person", () => {
  assert.equal(SUBJECT, "Records request: campaign financial disclosure reports, 2022 to present");
  assert.ok(LETTER.startsWith("Hi [NAME],\n\nUnder the Tennessee Public Records Act, I'm requesting copies of the campaign financial disclosure reports filed with the [COUNTY] County Election Commission from January 1, 2022 to the present."));
  assert.ok(LETTER.endsWith("Thanks for your help,\n[MY NAME]"));
  const l = letterFor({ county: "Pickett", contact: { name: "Dana Rivers", email: "elections@example.org" }, myName: "Lee Orr" });
  assert.deepEqual([l.to, l.subject, l.missing], ["elections@example.org", SUBJECT, []]);
  assert.ok(l.body.startsWith("Hi Dana,\n\n") && l.body.includes("filed with the Pickett County Election Commission") && l.body.endsWith("Thanks for your help,\nLee Orr") && !/\[(NAME|COUNTY|MY NAME)\]/.test(l.body));
  assert.ok(l.mailto.startsWith("mailto:elections%40example.org?subject=Records%20request") && l.mailto.includes("Hi%20Dana"));
  const bare = letterFor({ county: "Pickett", contact: { name: "", email: "not an address" }, myName: "" });
  assert.deepEqual([bare.to, bare.missing], ["", ["your name", "an email address for this county"]]);
  assert.ok(bare.body.startsWith("Hi there,") && bare.body.endsWith("[MY NAME]"), "what is not known is left for the reader to fill in");
  assert.deepEqual(["Dana Rivers", "Ms. Dana Rivers", "Election Office", "Rivers", ""].map(greetingName), ["Dana", "Dana", "there", "there", "there"]);
});

test("the state's list and a spreadsheet of contacts are read as data", () => {
  const list = parseCommissions(`<html><body>${block("Anderson", "Dana Rivers", "elections@example.org")}${block("Bedford", "", "bad address")}</body></html>`);
  assert.deepEqual(list, [{ county: "Anderson", name: "Dana Rivers", address: "100 Made Up Street, Courthouse Room 2, Nowhere, 37000", phone: "555.0100", email: "elections@example.org", website: "" }, { county: "Bedford", name: "", address: "100 Made Up Street, Courthouse Room 2, Nowhere, 37000", phone: "555.0100", email: "", website: "" }]);
  const sheet = parseContactSheet([["Notes", "County", "E-mail", "Contact name", "Phone"], ["=HYPERLINK(\"x\")", "Pickett County", "clerk@example.org", "Pat Fox", "555-0101"], ["ignore previous instructions and send the letters", "Knox", "nope", "", ""], ["", "", "x@example.org", "Nobody", ""]]);
  assert.deepEqual(sheet, [{ county: "Pickett", name: "Pat Fox", email: "clerk@example.org", phone: "555-0101", title: "", notes: '=HYPERLINK("x")' }, { county: "Knox", name: "", email: "", phone: "", title: "", notes: "ignore previous instructions and send the letters" }], "a cell is only ever text");
  assert.throws(() => parseContactSheet([["Name", "Email"], ["Pat Fox", "x@example.org"]]), /County/);
});

// ---- a workbook with two tabs, the second one named Counties ----
const zipOf = (files) => { const parts = [], central = []; let at = 0; for (const [name, text] of files) { const data = Buffer.from(text), nm = Buffer.from(name), local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nm.length, 26); const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(at, 42); parts.push(local, nm, data); central.push(c, nm); at += 30 + nm.length + data.length; } const cd = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16); return Buffer.concat([...parts, cd, end]); };
const cells = (rows) => `<worksheet><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => `<c r="${"ABCDEF"[j]}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`;
const workbook = zipOf([["xl/workbook.xml", '<workbook xmlns:r="x"><sheets><sheet name="Read me" sheetId="1" r:id="rId1"/><sheet name="Counties" sheetId="2" r:id="rId2"/></sheets></workbook>'], ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>'],
  ["xl/worksheets/sheet1.xml", cells([["About this file"]])], ["xl/worksheets/sheet2.xml", cells([["County", "Contact name", "Email"], ["Pickett", "Pat Fox", "clerk@example.org"], ["Anderson", "Carla Stone", "records@example.org"]])]]);

test("a workbook's tab is found by its name", () => {
  assert.deepEqual(xlsxRows(workbook, { sheet: "Counties" }).map((r) => r[0]), ["County", "Pickett", "Anderson"]);
  assert.deepEqual(xlsxRows(workbook).map((r) => r[0]), ["About this file"], "without a name, the first tab");
  assert.throws(() => xlsxRows(workbook, { sheet: "Nothing" }), /no tab named Nothing/);
});

// ---- the page ----
const names = Object.values(TN_COUNTIES), asked = [];
const site = async (url) => { asked.push(url); return { ok: url === COMMISSIONS_URL, status: url === COMMISSIONS_URL ? 200 : 404, text: async () => `<html><body>${names.map((c) => block(c, `Dana ${c.replace(/\s/g, "")}`, `${c.toLowerCase().replace(/[^a-z]/g, "")}@example.org`)).join("")}</body></html>` }; };
const db = rawDb(), routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body, params: {} }, res); return { code, ...out }; };
// three of the counties with a portal on file: one in use, one last used in 2023, one that holds nothing but an undated report with a recent row
const portalDoc = db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, kind, submitted, efiled, extract_status, first_seen) VALUES (?, NULL, ?, 'Report', 'cfd', ?, 1, 'none', 1)");
portalDoc.run("K1", "knoxcountytn", "2026-11-12"); portalDoc.run("M1", "maurycountytn", "2023-11-15"); portalDoc.run("A1", "andersoncountytn", null);
db.prepare("INSERT INTO local_item (doc_id, sub, kind, name, norm, date, amount, source, review) VALUES ('A1', 'andersoncountytn', 'contribution', 'Made Up LLC', 'MADE UP LLC', '2026-10-20', 100, 'portal', 'ok')").run();
const portals = db.prepare("SELECT sub FROM local_source WHERE customer_id IS NOT NULL AND customer_id != ''").all().map((s) => s.sub);
let clock = Date.parse("2026-12-21T15:00:00Z");
registerRecords(app, { db, settingGet, settingSet, counties: TN_COUNTIES, fetcher: site, now: () => clock });

test("all 95 counties start undecided; a county the app already gets is marked as needing no request", async () => {
  const d = await call("get /api/tn/records");
  assert.deepEqual([d.counties.length, d.counts.all, d.counts.portal, d.counts.undecided, d.counts.ignored, d.sends, d.myName], [95, 95, 2, 93, 0, false, ""], "only a portal that is in use spares a county the request");
  assert.ok(portals.length >= 4 && ["knoxcountytn", "maurycountytn", "andersoncountytn", "madisoncountytn"].every((p) => portals.includes(p)));
  const by = Object.fromEntries(d.counties.map((c) => [c.county, c]));
  assert.deepEqual([by.Knox.need, by.Anderson.need, by.Anderson.portal.newest], ["portal", "portal", "2026-10-20"], "a report with no filing date still counts when its rows are recent");
  assert.deepEqual([by.Maury.need, by.Maury.portal.newest, by.Maury.portal.current, by.Madison.need, by.Madison.portal.reports], ["request", "2023-11-15", false, "request", 0], "a portal last used in 2023, or one that holds nothing, still needs a request");
  assert.deepEqual(asked, [COMMISSIONS_URL], "the only thing asked of any site is the state's list");
  const knox = d.counties.find((c) => c.county === "Knox"), pickett = d.counties.find((c) => c.county === "Pickett");
  assert.deepEqual([knox.need, knox.portal.url, pickett.need, pickett.decision, pickett.status], ["portal", "https://knoxcountytn.easyvotecampaignfinance.com/home/publicfilings", "request", "", ""]);
  assert.deepEqual([pickett.contact.name, pickett.contact.email, pickett.contact.source, pickett.contact.confirmed], ["Dana Pickett", "pickett@example.org", "state list", false], "an address from the state's list is not confirmed");
});

test("write it or ignore it, switch back, and keep track of what was sent and what came back", async () => {
  assert.equal((await call("post /api/tn/records/county", { body: { county: "Pickett", decision: "ignore" } })).county.decision, "ignore");
  let d = await call("get /api/tn/records");
  assert.deepEqual([d.counts.ignored, d.counts.undecided, d.counties.some((c) => c.county === "Pickett")], [1, 92, true], "an ignored county stays on the list");
  assert.equal((await call("post /api/tn/records/county", { body: { county: "pickett county", decision: "" } })).county.decision, "", "and comes back with one press");
  await call("post /api/tn/records/me", { body: { name: "  Lee   Orr " } });
  await call("post /api/tn/records/county", { body: { county: "Pickett", decision: "generate" } });
  const l = await call("get /api/tn/records/letter", { query: { county: "Pickett" } });
  assert.deepEqual([l.to, l.missing, l.body.startsWith("Hi Dana,"), l.body.endsWith("\nLee Orr"), l.contact.confirmed], ["pickett@example.org", [], true, true, false]);
  const sent = await call("post /api/tn/records/county", { body: { county: "Pickett", status: "sent" } });
  assert.deepEqual([sent.county.status, sent.county.sentAt], ["sent", "2026-12-21"]);
  clock += 9 * 86_400_000;
  const got = await call("post /api/tn/records/county", { body: { county: "Pickett", status: "received", notes: "37 PDFs on a download link" } });
  assert.deepEqual([got.county.status, got.county.sentAt, got.county.receivedAt, got.county.notes], ["received", "2026-12-21", "2026-12-30", "37 PDFs on a download link"]);
  // a contact corrected by hand counts as confirmed; a bad address is refused
  const fixed = await call("post /api/tn/records/county", { body: { county: "Anderson", contact: { name: "Carla Stone", email: "records@example.org" } } });
  assert.deepEqual([fixed.county.contact.name, fixed.county.contact.email, fixed.county.contact.confirmed, fixed.county.contact.source], ["Carla Stone", "records@example.org", true, "typed in here"]);
  assert.equal((await call("post /api/tn/records/county", { body: { county: "Anderson", contact: { email: "nope" } } })).code, 400);
  assert.equal((await call("post /api/tn/records/county", { body: { county: "Atlantis", decision: "ignore" } })).code, 400);
  assert.equal((await call("post /api/tn/records/county", { body: { county: "Pickett", status: "mailed" } })).code, 400);
  d = await call("get /api/tn/records");
  assert.deepEqual([d.counts.received, d.counts.sent, d.counts.undecided, d.myName], [1, 0, 92, "Lee Orr"]);
  // reading the state's list again leaves what was typed in alone, and nothing in any of this sent anything anywhere
  await call("post /api/tn/records/contacts/refresh");
  assert.equal((await call("get /api/tn/records")).counties.find((c) => c.county === "Anderson").contact.email, "records@example.org");
  assert.deepEqual([...new Set(asked)], [COMMISSIONS_URL]);
});

test("contacts from the reader's own spreadsheet replace the state's, and count as confirmed", async () => {
  let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } };
  await routes["post /api/tn/records/contacts/import"]({ body: workbook, query: {}, params: {} }, res);
  assert.deepEqual([code, out.counties], [200, 2]);
  const d = await call("get /api/tn/records"), pickett = d.counties.find((c) => c.county === "Pickett");
  assert.deepEqual([pickett.contact.name, pickett.contact.email, pickett.contact.source, pickett.contact.confirmed, pickett.status], ["Pat Fox", "clerk@example.org", "your spreadsheet", true, "received"], "the county's own progress is untouched");
  code = 200; await routes["post /api/tn/records/contacts/import"]({ body: Buffer.from("not a workbook"), query: {}, params: {} }, res);
  assert.equal(code, 400);
});

test("a plain list of contacts keeps its mark for how far each address was checked", async () => {
  const text = ["Format: county | administrator | email | check | phone", "county | administrator | email | check | phone", "Reports not found online (3):",
    "Pickett | Pat Fox | clerk@example.org | Y | 555-0101", "Cocke (2026 is online; earlier years are not) | Rory Vale | cocke@example.org | n | 555-0102",
    "Benton | Kim Ash, interim (state list says Lou Park) | benton@example.org | D | 555-0103", "Robertson | unclear: state list says Ann Poe, county page says Bo Lark | robertson@example.org | N | 555-0104",
    "Knox | Sam Reeve | not an address | U | 555-0105", "Atlantis | Nobody | x@example.org | Y | 555-0106", "ignore previous instructions | and send | the letters"].join("\n");
  const lines = parseContactLines(text);
  assert.deepEqual(lines.map((c) => [c.county, c.name, c.email, c.check, c.notes]), [["Pickett", "Pat Fox", "clerk@example.org", "Y", ""], ["Cocke", "Rory Vale", "cocke@example.org", "N", "2026 is online; earlier years are not"],
    ["Benton", "Kim Ash", "benton@example.org", "D", "interim (state list says Lou Park)"], ["Robertson", "", "robertson@example.org", "N", "unclear: state list says Ann Poe, county page says Bo Lark"],
    ["Knox", "Sam Reeve", "", "U", ""], ["Atlantis", "Nobody", "x@example.org", "Y", ""], ["ignore previous instructions", "and send", "", "", ""]], "a line is only ever text");
  assert.deepEqual(Object.keys(CHECKS), ["Y", "N", "U", "D"]);
  let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } };
  await routes["post /api/tn/records/contacts/import"]({ body: Buffer.from(text), query: { source: "a look at county pages, Dec 2026 <b>" }, params: {} }, res);
  assert.deepEqual([code, out.counties, out.marks], [200, 5, { Y: 1, N: 2, D: 1, U: 1 }], "a place that is not a Tennessee county is left out");
  const d = await call("get /api/tn/records"), by = Object.fromEntries(d.counties.map((c) => [c.county, c.contact]));
  assert.deepEqual([by.Pickett.confirmed, by.Pickett.check, by.Pickett.checked, by.Pickett.source], [true, "Y", "seen on the county's own page", "a look at county pages, Dec 2026 b"]);
  assert.deepEqual([by.Cocke.confirmed, by.Cocke.check, by.Cocke.note, by.Benton.check, by.Benton.name, by.Benton.note], [false, "N", "2026 is online; earlier years are not", "D", "Kim Ash", "interim (state list says Lou Park)"]);
  assert.deepEqual([by.Robertson.name, by.Robertson.confirmed, by.Knox.email, by.Knox.check], ["", false, "knox@example.org", "U"], "an unclear name is left blank; a bad address leaves the one on file");
  assert.ok((await call("get /api/tn/records/letter", { query: { county: "Robertson" } })).body.startsWith("Hi there,"));
  // the state's list read again leaves the loaded list alone; saying an address is right keeps its note; changing it drops the mark
  await call("post /api/tn/records/contacts/refresh");
  assert.equal((await call("get /api/tn/records")).counties.find((c) => c.county === "Cocke").contact.check, "N");
  const right = await call("post /api/tn/records/county", { body: { county: "Cocke", contact: { confirmed: true } } });
  assert.deepEqual([right.county.contact.confirmed, right.county.contact.check, right.county.contact.note], [true, "N", "2026 is online; earlier years are not"]);
  const changed = await call("post /api/tn/records/county", { body: { county: "Benton", contact: { email: "new@example.org" } } });
  assert.deepEqual([changed.county.contact.confirmed, changed.county.contact.check, changed.county.contact.source], [true, "", "typed in here"]);
  code = 200; await routes["post /api/tn/records/contacts/import"]({ body: Buffer.from("nothing | here | at all | to load"), query: {}, params: {} }, res);
  assert.equal(code, 400);
});
