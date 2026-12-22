// State late reports: the Registry's list becomes documents for the reader, the reader works from what
// the filer typed, and a state late gift never counts toward a total here. Invented names throughout.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fec-late-"));
const { typedBlank, enteredDate, loadedDate, parseLateList, lateEmpty, lateDocId, STATE_LATE } = await import("../server/statelate.js");
const { readTyped, textHasDate } = await import("../server/localread.js");
const { registerLocal } = await import("../server/local.js");
const { rawDb } = await import("../server/db.js");

const record = (id, name, boxes = {}, extra = {}) => ({ _id: `x${id}`, sourceInfo: { formstack_form_id: "1", formstack_unique_id: String(id), active: "Y", ...extra },
  formInfo: { candidate_or_committee_name: name, date: "Oct 29, 2026", direct_contributions: "N/A", in_kind_contributions: "n/a", loans: "None", expenditures: "N/A", obligations: "N/A", phone_number: "555-0100", addresse1: "1 Filer St", city: "Nashville", state: "TN", zip_code: "37201", ...boxes },
  loadDate: "Fri, 30 Oct 2026 02:10:00 GMT" });
const TYPED = "Dana Rivers, 12 Elm St, Franklin, TN 37064 - 10/27/2026 - $1,500 Individual\r\nCounty Bank PAC; 9 Main St, Nashville, TN 37201; $2,500; 10-28-26";

test("a box left empty is known by what people type into it", () => {
  assert.deepEqual(["N/A", "n/a", "NA", "N.A.", "N?A", "None.", "0", "$0.00", "-", "", "No contributions", "Nothing to report"].map(typedBlank), Array(12).fill(true));
  assert.deepEqual(["Dana Rivers $500", "NA Corp, $5", "none but the $50 below"].map(typedBlank), [false, false, false]);
});

test("the Registry's list is read into reports, and the filer's own contact details are left behind", () => {
  const list = parseLateList({ success: true, data: [record(1001, "  Friends of  Dana Rivers ", { direct_contributions: TYPED }), record(1002, "Lee for Senate"), record(1003, "Gone", {}, { active: "N" }), record(1001, "A second copy"), { sourceInfo: {} }] });
  assert.deepEqual(list.map((r) => [r.id, r.name, r.entered, r.submitted]), [["1001", "Friends of Dana Rivers", "2026-10-29", "2026-10-29"], ["1002", "Lee for Senate", "2026-10-29", "2026-10-29"]], "the day is the day it was in Nashville");
  assert.deepEqual(Object.keys(list[0].body), ["contributions", "inkind", "loans", "expenditures", "obligations"]);
  assert.ok(!JSON.stringify(list).includes("555-0100") && !JSON.stringify(list).includes("1 Filer St"));
  assert.deepEqual([lateEmpty(list[0].body), lateEmpty(list[1].body)], [false, true]);
  assert.deepEqual([enteredDate("October 3, 2026"), enteredDate("soon"), loadedDate("nonsense"), parseLateList(null)], ["2026-10-03", null, null, []]);
});

test("a date counts only when it is in the text as typed", () => {
  assert.deepEqual([textHasDate(TYPED, "2026-10-27"), textHasDate(TYPED, "2026-10-28"), textHasDate(TYPED, "2026-10-29"), textHasDate("Oct. 3rd", "2026-10-03"), textHasDate("3 October", "2026-10-03"), textHasDate("11/1/2026", "2026-01-01"), textHasDate(TYPED, "soon")], [true, true, false, true, true, false, false]);
});

// the model's answer for the text above: two real entries (one with a date that is not there), and one it made up
const answer = { rows: [{ name: "Dana Rivers", amount: 1500, date: "2026-10-27", address: "12 Elm St", city: "Franklin", state: "TN", zip: "37064" }, { name: "County Bank PAC", amount: "$2,500", date: "2026-10-30" }, { name: "Made Up LLC", amount: 9000, date: null }] };
test("each entry the model lists must be in what was typed; the rest wait for a person", async () => {
  const asked = [];
  const out = await readTyped({ contributions: TYPED, inkind: "N/A", loans: "Dana Rivers lent $700 on 10/26/2026" }, { models: { text: "m" }, blank: typedBlank, askFn: async (_m, prompt) => { asked.push(prompt); return prompt.includes('"Loans"') ? { rows: [{ name: "Dana Rivers", amount: 700, date: "2026-10-26" }] } : answer; } });
  assert.equal(asked.length, 2, "an empty box is not sent to the model");
  assert.deepEqual(out.rows.map((r) => [r.kind, r.name, r.amount, r.date, r.review, r.source]), [["contribution", "Dana Rivers", 1500, "2026-10-27", "ok", "typed"], ["contribution", "County Bank PAC", 2500, null, "ok", "typed"], ["contribution", "Made Up LLC", 9000, null, "pending", "typed"], ["loan", "Dana Rivers", 700, "2026-10-26", "ok", "typed"]]);
  assert.ok(out.rows[1].flags.includes("date_not_in_text") && out.rows[2].flags.includes("amount_not_in_text") && out.rows[2].flags.includes("name_not_in_text"));
  assert.deepEqual([out.method, out.pages, out.flags], ["typed", 1, []]);
  // fewer entries than dollar amounts, or none at all, is said on the report
  const few = await readTyped({ contributions: TYPED }, { models: { text: "m" }, blank: typedBlank, askFn: async () => ({ rows: answer.rows.slice(0, 1) }) });
  assert.match(few.flags[0], /2 dollar amounts and 1 entry was read/);
  assert.match((await readTyped({ contributions: TYPED }, { models: { text: "m" }, blank: typedBlank, askFn: async () => ({ rows: [] }) })).flags[0], /no entry could be read/);
  // an amount typed with a comma straight after it is still that amount; one that only begins a larger number is not
  const commas = await readTyped({ contributions: "Dana Rivers, 12 Elm St, Franklin, TN 37064, $1000, Oct 26, 2026 (Individual)\nLee Orr, 4 Oak St, $1,600, 10/26/2026\nPat Fox $2,500,000" }, { models: { text: "m" }, blank: typedBlank, askFn: async () => ({ rows: [{ name: "Dana Rivers", amount: 1000, date: "2026-10-26" }, { name: "Lee Orr", amount: 1600, date: "2026-10-26" }, { name: "Pat Fox", amount: 2500 }] }) });
  assert.deepEqual(commas.rows.map((r) => [r.name, r.review, r.date]), [["Dana Rivers", "ok", "2026-10-26"], ["Lee Orr", "ok", "2026-10-26"], ["Pat Fox", "pending", null]]);
  await assert.rejects(readTyped({ contributions: TYPED }, { models: { text: "m" }, blank: typedBlank, askFn: async () => { throw Object.assign(new Error("fetch failed"), { network: true }); } }), /did not answer/);
});

test("state late reports are queued, read, shown beside county ones, and never counted here", async () => {
  const routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
  const local = registerLocal(app, { askFn: async () => answer });
  const call = async (route, req = {}) => { let out, code = 200; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[route]({ query: {}, params: {}, body: {}, ...req }, res); return { code, ...out }; };
  const db = rawDb(), list = (boxes) => ({ data: [record(1001, "Friends of Dana Rivers", boxes), record(1002, "Lee for Senate")] });
  assert.deepEqual(await local.syncStateLate({ json: list({ direct_contributions: TYPED }) }), { ok: true, listed: 2, added: 2, changed: 0 });
  const docs = () => db.prepare("SELECT doc_id id, name, kind, submitted, extract_status s, filer_id f FROM local_doc WHERE sub = ? ORDER BY doc_id").all(STATE_LATE).map((d) => [d.id, d.name, d.kind, d.submitted, d.s, d.f]);
  assert.deepEqual(docs(), [["SL1001", "Friends of Dana Rivers", "interim", "2026-10-29", "none", null], ["SL1002", "Lee for Senate", "interim", "2026-10-29", "done", null]], "a report with no money in is stored as read");
  assert.deepEqual(await local.syncStateLate({ json: list({ direct_contributions: TYPED }) }), { ok: true, listed: 2, added: 0, changed: 0 }, "asking again adds nothing");
  assert.equal((await local.syncStateLate({ json: { data: [] } })).error, "The Registry’s list of late reports came back empty.");

  await local.readOne(db.prepare("SELECT * FROM local_doc WHERE doc_id = ?").get(lateDocId(1001)));
  const items = () => db.prepare("SELECT id, name, amount, review, recipient, source FROM local_item WHERE doc_id = 'SL1001' ORDER BY amount").all();
  assert.deepEqual(items().map((i) => [i.name, i.amount, i.review, i.recipient, i.source]), [["Dana Rivers", 1500, "repeat", "Friends of Dana Rivers", "typed"], ["County Bank PAC", 2500, "repeat", "Friends of Dana Rivers", "typed"], ["Made Up LLC", 9000, "pending", "Friends of Dana Rivers", "typed"]]);
  const counted = () => db.prepare("SELECT COUNT(*) n FROM local_item WHERE sub = ? AND review IN ('ok','approved','edited')").get(STATE_LATE).n;
  assert.equal(counted(), 0);

  const late = await call("get /api/tn/local/late", { query: { scope: "state" } });
  assert.deepEqual(late.gifts.map((g) => [g.name, g.became, g.filer, g.stateReport, g.county]), [["Made Up LLC", "held", "Friends of Dana Rivers", true, null], ["County Bank PAC", "state", "Friends of Dana Rivers", true, null], ["Dana Rivers", "state", "Friends of Dana Rivers", true, null]]);
  assert.deepEqual([late.totals.reports, late.totals.stateReports, late.totals.read, late.totals.state, late.totals.held, late.totals.heldAmount, late.stateList.reports.n], [2, 2, 2, 2, 1, 9000, 2]);
  assert.equal((await call("get /api/tn/local/late", { query: { scope: "county" } })).totals.reports, 0);
  assert.ok(!(await call("get /api/tn/local/sources")).sources.some((s) => s.sub === STATE_LATE), "the stand-in source is not listed as a county");
  const doc = await call("get /api/tn/local/doc/:id", { params: { id: "SL1001" } });
  assert.deepEqual([doc.doc.filer, doc.doc.state, doc.typed.contributions], ["Friends of Dana Rivers", true, TYPED.replace(/\r\n/g, "\n")]);

  // a person's ruling: right as read, and still not counted here
  const made = items().find((i) => i.name === "Made Up LLC");
  await call("post /api/tn/local/item/:id", { params: { id: String(made.id) }, body: { action: "edit", fields: { amount: 900 } } });
  assert.deepEqual([{ ...db.prepare("SELECT review, amount FROM local_item WHERE id = ?").get(made.id) }, counted()], [{ review: "repeat", amount: 900 }, 0]);
  await call("post /api/tn/local/item/:id", { params: { id: String(made.id) }, body: { action: "reopen" } });
  await call("post /api/tn/local/doc/:id/review", { params: { id: "SL1001" }, body: { action: "approve" } });
  assert.deepEqual([db.prepare("SELECT review FROM local_item WHERE id = ?").get(made.id).review, counted()], ["repeat", 0]);

  // the filer changes what they typed: the report is read again, and the row a person ruled on is kept, once
  assert.deepEqual(await local.syncStateLate({ json: list({ direct_contributions: `${TYPED}\r\nMade Up LLC $900` }) }), { ok: true, listed: 2, added: 0, changed: 1 });
  assert.equal(docs()[0][4], "none");
  await local.readOne(db.prepare("SELECT * FROM local_doc WHERE doc_id = 'SL1001'").get());
  assert.deepEqual(items().map((i) => [i.name, i.amount, i.review]), [["Made Up LLC", 900, "repeat"], ["Dana Rivers", 1500, "repeat"], ["County Bank PAC", 2500, "repeat"], ["Made Up LLC", 9000, "pending"]]);
  assert.equal(counted(), 0);
});
