import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { csvRows, excelDate } from "../server/xlsx.js";
import { textHasAmount, textHasName, namesAgree, checkRows, checkTotals, repairTotals, pageType, inReadingHours, holdOverReport, NO_TOTAL } from "../server/localread.js";

// tnstate.js opens the database when it loads: give it a throwaway folder first.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fec-test-"));
const { parseBillVotes } = await import("../server/tnstate.js");
const { queueDates, registerLocal, dueForSync } = await import("../server/local.js");
const { rawDb, settingSet } = await import("../server/db.js");

test("amount confirmation is literal and does not accept a near miss", () => {
  const t = "Amount of Contribution: $1,800.0\n 0   Date 4/17/2024   $250.00  $1,800.75";
  assert.ok(textHasAmount(t, 250));
  assert.ok(textHasAmount("Amount $1,800.00", 1800));
  assert.ok(textHasAmount("Amount $1,800.0\n0", 1800), "value wrapped across two lines");
  assert.ok(textHasAmount(t, 1800.75));
  assert.ok(!textHasAmount("total $1,800.75", 1800), "1,800.75 must not confirm 1,800");
  assert.ok(!textHasAmount("paid $11,800.00", 1800));
  assert.ok(!textHasAmount("paid $1,800.00", 180));
  assert.ok(!textHasAmount(t, 0));
});

test("names: literal match in text, tolerant match between two handwriting readings", () => {
  assert.ok(textHasName("First Name: Wade   Last Name: Farmer", "FARMER, WADE"));
  assert.ok(!textHasName("First Name: Wade   Last Name: Farmer", "FARMER, WAYNE"));
  assert.ok(namesAgree("BUCKINGHAM, SCOTT", "Scott Buckingham"));
  assert.ok(namesAgree("BUCKINGHAM, SCOTT", "BUCKINGHAN, SCOTT"), "one letter apart");
  assert.ok(!namesAgree("BUCKINGHAM, SCOTT", "BUCKWHOM, SCOTT"), "a different reading is a disagreement");
});

test("text page: a row the model invented is held for review", () => {
  const text = "ITEMIZED STATEMENT OF CONTRIBUTIONS\nWade Farmer 250 McCarty Church Road $1,800.00 4/17/2024\nTOTAL $1,800.00";
  const rows = [{ kind: "contribution", name: "FARMER, WADE", amount: 1800, date: "2024-04-17" }, { kind: "contribution", name: "SMITH, JOHN", amount: 500, date: "2024-04-18" }];
  const out = checkRows(rows, { scanned: false, text, pageTotal: 1800, periodStart: "2024-04-01", periodEnd: "2024-06-30" });
  assert.equal(out.rows[1].review, "pending");
  assert.ok(out.rows[1].flags.includes("amount_not_in_text") && out.rows[1].flags.includes("name_not_in_text"));
  assert.ok(out.rows.every((r) => r.flags.includes("page_total_mismatch")), "2,300 read vs 1,800 printed");
  const good = checkRows([rows[0]], { scanned: false, text, pageTotal: 1800, periodStart: "2024-04-01", periodEnd: "2024-06-30" });
  assert.equal(good.rows[0].review, "ok");
  assert.equal(good.rows[0].source, "pdf-text");
});

test("scanned page: only two agreeing readers plus a matching total pass", () => {
  const a = [{ kind: "contribution", name: "JONES, MARY", amount: 500, date: "2022-03-01" }, { kind: "contribution", name: "ACME PAVING", amount: 1000, date: "2022-03-02" }];
  const agree = checkRows(a, { scanned: true, text: "", second: [{ name: "Mary Jones", amount: 500, date: "2022-03-01" }, { name: "ACME PAVING", amount: 1000, date: "2022-03-02" }], pageTotal: 1500 });
  assert.deepEqual(agree.rows.map((r) => r.review), ["ok", "ok"]);
  const noTotal = checkRows(a, { scanned: true, text: "", second: [{ name: "Mary Jones", amount: 500, date: "2022-03-01" }, { name: "ACME PAVING", amount: 1000, date: "2022-03-02" }], pageTotal: null });
  assert.ok(noTotal.rows.every((r) => r.review === "ok" && r.flags.includes(NO_TOTAL)), "no running total on the page: two agreeing readings are enough, and the row says so");
  const noTotalAlone = checkRows(a, { scanned: true, text: "", second: [{ name: "Mary Jones", amount: 500, date: "2022-03-01" }], pageTotal: null });
  assert.deepEqual(noTotalAlone.rows.map((r) => r.review), ["ok", "pending"], "a row only one reader saw still waits for a person");
  const noDate = checkRows([{ ...a[0], date: null }], { scanned: true, text: "", second: [{ name: "Mary Jones", amount: 500, date: "2022-03-01" }], pageTotal: null });
  assert.equal(noDate.rows[0].review, "pending", "any other doubt still holds it");
  const differ = checkRows(a, { scanned: true, text: "", second: [{ name: "Mary Jones", amount: 800, date: "2022-03-01" }, { name: "ACME PAVING", amount: 1000, date: "2022-03-02" }, { name: "EXTRA ROW", amount: 75 }], pageTotal: 1500 });
  assert.equal(differ.rows[0].review, "pending");
  assert.ok(differ.rows[0].flags.includes("amount_not_confirmed"));
  assert.equal(differ.missed.length, 2, "rows only the second reader saw are reported");
  const single = checkRows(a, { scanned: true, text: "", second: null, pageTotal: 1500 });
  assert.ok(single.rows.every((r) => r.review === "pending" && r.flags.includes("amount_single_reader")));
  const carried = checkRows(a, { scanned: true, text: "ACME PAVING 1,000.00 Mary Jones 500.00", second: null, prior: 2000, pageTotal: 3500 });
  assert.deepEqual(carried.rows.map((r) => r.review), ["ok", "ok"], "typed scan confirmed by Tesseract, total carried from the page before");
});

test("scanned page: the second reading has to agree on the date too", () => {
  const fee = (date) => ({ kind: "expenditure", name: "County Bank", amount: 7, date });
  // two entries alike but for the date, listed the other way round by the second reading: each finds its own
  const swapped = checkRows([fee("2024-04-30"), fee("2024-05-31")], { scanned: true, text: "", second: [fee("2024-05-31"), fee("2024-04-30")], pageTotal: 14 });
  assert.deepEqual(swapped.rows.map((r) => r.review), ["ok", "ok"]);
  // "11-7/25" read as 7 November by one reading and 11 July by the other
  const differ = checkRows([{ kind: "contribution", name: "RIVERS, DANA", amount: 250, date: "2025-07-11" }], { scanned: true, text: "", second: [{ name: "Dana Rivers", amount: 250, date: "2025-11-07" }], pageTotal: 250 });
  assert.equal(differ.rows[0].review, "pending");
  assert.deepEqual(differ.rows[0].flags, ["readers_disagree_on_date:2025-11-07"]);
  const unread = checkRows([fee("2024-04-30")], { scanned: true, text: "", second: [{ name: "County Bank", amount: 7, date: null }], pageTotal: 7 });
  assert.equal(unread.rows[0].review, "pending");
  assert.deepEqual(unread.rows[0].flags, ["date_not_confirmed"]);
  // one date wrong among two alike: the right one is counted, the other waits
  const one = checkRows([fee("2024-04-30"), fee("2024-07-30")], { scanned: true, text: "", second: [fee("2024-04-30"), fee("2024-05-31")], pageTotal: 14 });
  assert.deepEqual(one.rows.map((r) => r.review), ["ok", "pending"]);
  assert.ok(one.rows[1].flags.includes("readers_disagree_on_date:2024-05-31"));
  // a typed page that Tesseract confirms and nobody read twice is judged as before
  const typed = checkRows([fee("2024-04-30")], { scanned: true, text: "County Bank 7.00", second: null, pageTotal: 7 });
  assert.equal(typed.rows[0].review, "ok");
});

test("summary arithmetic and page classification", () => {
  assert.equal(checkTotals({ balance_last: 16804.87, receipts: 1800, disbursements: 208.29, balance: 18396.58 }).adds, true);
  assert.equal(checkTotals({ balance_last: 200, receipts: 290.5, disbursements: 290.5, balance: 0 }).adds, false);
  assert.equal(checkTotals({}), null);
  assert.equal(pageType("ITEMIZED STATEMENT OF CONTRIBUTIONS - CANDIDATE"), "contributions");
  assert.equal(pageType("ITEMIZED STATEMENT OF EXPENDITURES - CANDIDATE"), "expenditures");
  assert.equal(pageType("CAMPAIGN FINANCIAL DISCLOSURE STATEMENT ... 12. Summary: a. Balance On Hand Last Report"), "summary");
  assert.equal(pageType("SUMMARY PAGE - CANDIDATE 15. Receipts: b. Itemized Contributions"), "summary");
});

test("summary repair only accepts a figure that is printed on the page", () => {
  const text = "a. BALANCE ON HAND LAST REPORT $1,232.30\n b. TOTAL RECEIPTS $6,859.15\n $6,859.15\n c. TOTAL DISBURSEMENTS\n d. BALANCE ON HAND $1,232.30";
  const t = repairTotals(checkTotals({ balance_last: 1232.3, receipts: 6859.15, disbursements: 0, balance: 1232.3 }), text);
  assert.equal(t.disbursements, 6859.15); assert.equal(t.adds, true); assert.equal(t.repaired.field, "disbursements");
  const once = "LAST REPORT $1,232.30 RECEIPTS $6,859.15 BALANCE $1,232.30"; // the figure appears once, and receipts already uses it
  assert.equal(repairTotals(checkTotals({ balance_last: 1232.3, receipts: 6859.15, disbursements: 0, balance: 1232.3 }), once).adds, false);
});

test("bill votes: committee and floor blocks parse into counts and names", () => {
  const html = `<asp:Panel ID="pnlHouseVotes" runat="server"><h3>House</h3><p> HB0364 by Alexander - HOUSE INSURANCE COMMITTEE: <br />Rec. for pass; ref to Finance, Ways, and Means Committee 2/26/2025 <br/> Passed<br/>&nbsp;&nbsp;Ayes...............................................18<br/>&nbsp;&nbsp;Noes................................................1<br/><br/>&nbsp;&nbsp;Representatives voting Aye were: Cepicky, Freeman, Jones R -- 3.<br/><br/>&nbsp;&nbsp;Representatives voting No were: Hakeem -- 1.<br/><br/> </p></asp:Panel>
    <asp:Panel ID="pnlSenateVotes" runat="server"><p> SB0650 by Crowe - FLOOR VOTE: <br />Third Consideration 3/1/2025 <br/> Passed<br/>Ayes................................................9<br/>Noes................................................0<br/><br/>Senators voting Aye were: Crowe, Haile -- 2.<br/><br/></p></asp:Panel>`;
  const v = parseBillVotes(html);
  assert.equal(v.length, 2);
  assert.deepEqual([v[0].chamber, v[0].bill, v[0].body, v[0].date, v[0].ayes, v[0].noes], ["House", "HB0364", "HOUSE INSURANCE COMMITTEE", "2025-02-26", 18, 1]);
  assert.deepEqual(v[0].aye, ["Cepicky", "Freeman", "Jones R"]); assert.deepEqual(v[0].no, ["Hakeem"]);
  assert.equal(v[1].bill, "SB0650"); assert.equal(v[1].result, "Passed");
});

test("csv and excel helpers", () => {
  assert.deepEqual(csvRows('a,b\n"x, y","1,980,000"\n'), [["a", "b"], ["x, y", "1,980,000"]]);
  assert.equal(excelDate("44302.208333333336"), "2021-04-16");
});

test("reading hours: plain range, range across midnight, and no limit", () => {
  assert.ok(inReadingHours({ fromHour: 9, toHour: 17 }, 9));
  assert.ok(!inReadingHours({ fromHour: 9, toHour: 17 }, 17), "the end hour is not included");
  assert.ok(inReadingHours({ fromHour: 22, toHour: 7 }, 23));
  assert.ok(inReadingHours({ fromHour: 22, toHour: 7 }, 3));
  assert.ok(!inReadingHours({ fromHour: 22, toHour: 7 }, 12));
  assert.ok(inReadingHours({ fromHour: null, toHour: null }, 12), "no hours set means any time");
  assert.ok(inReadingHours({ fromHour: 5, toHour: 5 }, 12), "the same hour twice means any time");
  assert.ok(inReadingHours({}, 0));
});

test("a loan dated before the reporting period is not held for review; a gift is", () => {
  const text = "STOREY, RICK 14,000.00 03/16/2018\nSMITH, JANE 250.00 03/16/2018";
  const period = { scanned: false, text, periodStart: "2022-01-16", periodEnd: "2022-03-31" };
  const loan = checkRows([{ kind: "loan", name: "STOREY, RICK", amount: 14000, date: "2018-03-16" }], period).rows[0];
  assert.equal(loan.review, "ok", "an unpaid loan is listed again under its original date");
  const gift = checkRows([{ kind: "contribution", name: "SMITH, JANE", amount: 250, date: "2018-03-16" }], period).rows[0];
  assert.equal(gift.review, "pending");
  assert.ok(gift.flags.includes("date_outside_period"));
  const late = checkRows([{ kind: "loan", name: "STOREY, RICK", amount: 14000, date: "2022-06-01" }], { ...period, text: text + " 06/01/2022" }).rows[0];
  assert.ok(late.flags.includes("date_outside_period"), "a loan dated after the period is still out of place");
});

test("rows counted without a page total may not exceed what the report states", () => {
  const row = (kind, amount, flags = [NO_TOTAL], review = "ok") => ({ kind, amount, flags, review });
  const fits = [row("contribution", 600), row("contribution", 300, [])];
  assert.equal(holdOverReport(fits, { receipts: 1000, disbursements: 50 }).length, 0, "a report that comes up short is missing rows, not wrong ones");
  const over = [row("expenditure", 900), row("expenditure", 400, []), row("contribution", 10)];
  assert.equal(holdOverReport(over, { receipts: 1000, disbursements: 1000 }).length, 1);
  assert.deepEqual(over.map((r) => r.review), ["pending", "ok", "ok"], "only the side that is over, and only rows without a page total");
  assert.ok(over[0].flags.includes("more_than_report_total"));
  assert.equal(holdOverReport([row("expenditure", 900)], null).length, 0, "no stated figure: nothing to compare with");
});

test("queue dates: followed first, each county done when its last report is", () => {
  const now = Date.UTC(2026, 11, 16), day = 86_400_000;
  const q = [{ sub: "b", filer_id: "F1", followed: true }, { sub: "a", filer_id: "X" }, { sub: "b", filer_id: "Y" }, { sub: "a", filer_id: "Z" }];
  const d = queueDates(q, 2, now);
  assert.equal(d.followed, now + day / 2);
  assert.equal(d.filers.F1, now + day / 2);
  assert.equal(d.subs.b, now + 1.5 * day);
  assert.equal(d.all, now + 2 * day);
  assert.equal(queueDates(q, null, now).all, null, "no pace known: no date");
});

// the routes themselves, on a throwaway database, with a stand-in for express
test("following a candidate or a race changes the reading order and the filer list", async () => {
  const routes = {};
  const app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
  const local = registerLocal(app);
  const call = async (route, req = {}) => { let out, code = 200; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[route]({ query: {}, params: {}, body: {}, ...req }, res); return { code, ...out }; };
  const db = rawDb(), now = Date.now();
  const filer = db.prepare("INSERT INTO local_filer (filer_id, sub, county, first, last, display, office, status, norm, first_seen, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?)");
  const doc = db.prepare("INSERT INTO local_doc (doc_id, filer_id, sub, name, kind, submitted, efiled, extract_status, first_seen, extracted_at, totals, flags) VALUES (?, ?, ?, ?, 'cfd', ?, 0, ?, ?, ?, ?, ?)");
  for (const [id, sub, first, last, office] of [["F1", "knoxcountytn", "Ann", "Lee", "Mayor"], ["F2", "knoxcountytn", "Bob", "Ray", "MAYOR "], ["F3", "shelbycountytn", "Cal", "Orr", "Sheriff"], ["F4", "washingtoncountytn", "Dee", "Fox", "Clerk"]])
    filer.run(id, sub, sub, first, last, `${last}, ${first}`, office, `${last} ${first}`.toUpperCase(), now, now);
  doc.run("D1", "F1", "knoxcountytn", "old", "2019-01-01", "none", now, null, null, null);
  doc.run("D2", "F2", "knoxcountytn", "older", "2018-01-01", "none", now, null, null, null);
  doc.run("D3", "F3", "shelbycountytn", "new", "2026-10-01", "none", now, null, null, null);
  doc.run("D4", "F4", "washingtoncountytn", "home", "2020-01-01", "none", now, null, null, null);
  const order = async () => (await call("get /api/tn/local/sources")).progress;
  let p = await order();
  assert.deepEqual([p.waiting, p.followedWaiting, p.follows.length], [4, 0, 0]);

  assert.equal((await call("post /api/tn/local/follow", { body: { filerId: "nobody" } })).code, 404);
  assert.equal((await call("post /api/tn/local/follow", { body: { sub: "knoxcountytn", office: "Coroner" } })).code, 404);
  const race = await call("post /api/tn/local/follow", { body: { sub: "knoxcountytn", office: "Mayor" } });
  assert.equal(race.follows[0].accounts, 2, "the office is matched whatever its capitals and spaces");
  p = await order();
  assert.equal(p.followedWaiting, 2);
  assert.equal((await call("get /api/tn/local/filers", { query: { followed: "1" } })).filers.length, 2);
  // the counties picked on the map narrow the list of every county (this stand-in names a county by its source)
  assert.deepEqual((await call("get /api/tn/local/filers", { query: { counties: "knoxcountytn|shelbycountytn" } })).filers.map((f) => f.id).sort(), ["F1", "F2", "F3"]);
  assert.deepEqual([(await call("get /api/tn/local/filers", { query: { counties: "washingtoncountytn" } })).total, (await call("get /api/tn/local/filers", { query: { counties: "nowhere" } })).total, (await call("get /api/tn/local/filers", { query: { sub: "shelbycountytn", counties: "knoxcountytn" } })).total], [1, 0, 1]);

  // a date limit on the background reader does not cut off someone who is followed
  settingSet("localReaderAuto", JSON.stringify({ enabled: false, since: "2026-01-01" }));
  await call("post /api/tn/local/follow", { body: { filerId: "F4" } });
  p = await order();
  assert.equal(p.waiting, 4, "D3 by date; D1, D2 and D4 because they are followed");
  assert.deepEqual(p.follows.map((f) => [f.kind, f.waiting]), [["race", 2], ["filer", 1]]);
  await call("post /api/tn/local/follow", { body: { sub: "knoxcountytn", office: "Mayor", on: false } });
  p = await order();
  assert.deepEqual([p.waiting, p.followedWaiting], [2, 1]);

  // the stored rows: counted when only the page total is missing, held when the report says less
  const item = db.prepare("INSERT INTO local_item (doc_id, sub, filer_id, kind, name, norm, date, amount, source, flags, review) VALUES (?, 'shelbycountytn', 'F3', ?, ?, ?, '2026-09-01', ?, 'ocr', ?, 'pending')");
  doc.run("D5", "F3", "shelbycountytn", "read", "2026-09-01", "done", now, now, JSON.stringify({ receipts: 500, disbursements: 100 }), '["page 2: fetch failed"]');
  item.run("D5", "contribution", "A", "A", 200, JSON.stringify([NO_TOTAL]));
  item.run("D5", "contribution", "B", "B", 50, JSON.stringify([NO_TOTAL, "no_date"]));
  item.run("D5", "expenditure", "C", "C", 900, JSON.stringify([NO_TOTAL]));
  const r = local.repairStored();
  assert.deepEqual([r.confirmed, r.confirmedOver, r.reread], [1, 1, 1]);
  assert.deepEqual(db.prepare("SELECT name, review FROM local_item WHERE doc_id = 'D5' ORDER BY name").all().map((x) => `${x.name} ${x.review}`), ["A ok", "B pending", "C pending"]);
  assert.equal(local.repairStored().confirmed, 0, "a second run finds nothing left to do");
  const f3 = await call("get /api/tn/local/filer/:id", { params: { id: "F3" } });
  assert.deepEqual([f3.totals.raised, f3.totals.noTotal, f3.totals.noTotalAmt], [200, 1, 200]);
});

test("the weekly portal check judges each county by its own last sync", () => {
  const DAY = 86_400_000, now = 100 * DAY;
  const list = [
    { sub: "home", customer_id: 1, synced_at: now - 0.7 * DAY }, // the daily check was here yesterday
    { sub: "far", customer_id: 2, synced_at: now - 9.5 * DAY },
    { sub: "edge", customer_id: 3, synced_at: now - 6.9 * DAY },
    { sub: "never", customer_id: 4, synced_at: null },
    { sub: "uploads", customer_id: null, synced_at: now - 30 * DAY }, // files put in by hand: no portal to ask
  ];
  assert.deepEqual(dueForSync(list, now), ["far", "never"], "yesterday's sync of one county says nothing about the others");
  const tried = new Map([["far", now - 2 * 3_600_000]]);
  assert.deepEqual(dueForSync(list, now, tried), ["never"], "a county that could not be reached two hours ago waits a day");
  tried.set("far", now - 1.1 * DAY);
  assert.deepEqual(dueForSync(list, now, tried), ["far", "never"]);
  assert.deepEqual(dueForSync(list.slice(0, 1), now), [], "nothing due: nothing asked");
});
