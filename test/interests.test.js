// Local officials' statements of interests: the Commission's pages are read as they are written, then a stand-in for
// its site answers a county's list and its statements. Names and addresses here are invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fec-interest-"));
process.env.DATA_DIR = dir;
const { rawDb, settingGet, settingSet } = await import("../server/db.js");
const { parseInterestList, parseInterestStatement, interestYears, registerInterests, CONFLICT } = await import("../server/interests.js");

const row = (name, last, office, pid, fid, form = "8005") => `<tr class="odd"><td><a href="view_form_${form}.htm?name=${last}&amp;id=${pid}&amp;f=${fid}&amp;v=1">${name}</a></td><td>${office}</td><td>Pickett</td><td>SS-${form}</td></tr>`;
const listPage = (rows, total, from) => `<html><body><span class="pagebanner">${total} users found, displaying ${from} to ${from + rows.length - 1}.</span><span class="pagelinks"><a href="results.htm?d-49809-p=1">1</a>, <a href="results.htm?d-49809-p=2">2</a></span><table><thead><tr><th>Name</th><th>Position</th><th>County</th><th>Form</th></tr></thead><tbody>${rows.join("")}</tbody></table></body></html>`;
const statement = (name, parts) => `<html><body><div id="content"><div class="frame" id="8004"><form method="post"><h2>Report Year</h2><p>2026</p><h2>Date of Filing</h2><p>2025-12-15</p>
  <h2>Filer Contact Information </h2><p><strong>${name}</strong> <a href="dashboard.htm?id=1" class="lessobtrusive">View all statements</a><br />12 MADE UP LANE, <br />NOWHERE, TENNESSEE 38549<br />
  <h2>Office Held or Sought</h2><p>Incumbent <br/>County Mayor<br/>Pickett County <br/>${parts}<h2>Certification</h2><p>I certify.</p></form></div></div></body></html>`;

test("a results page and a statement are read as the Commission writes them", () => {
  const l = parseInterestList(listPage([row("DANA RIVERS", "RIVERS", "County Mayor", "11", "101"), row("LEE ORR", "ORR", "County Commission", "12", "102", "8004")], 38, 1));
  assert.deepEqual(l, { rows: [{ fid: "101", pid: "11", form: "8005", name: "DANA RIVERS", last: "RIVERS", position: "County Mayor", county: "Pickett" }, { fid: "102", pid: "12", form: "8004", name: "LEE ORR", last: "ORR", position: "County Commission", county: "Pickett" }], total: 38, pageParam: "d-49809-p" });
  assert.deepEqual(parseInterestList("<html><body>Nothing found to display.</body></html>"), { rows: [], total: 0, pageParam: "" });
  const s = parseInterestStatement(statement("DANA RIVERS", `<h2>Sources of Income</h2><p>MADE UP BANK &amp; TRUST CO: \n Income received by\n Filer\n </p><p>COUNTY OF PICKETT:\n Income received by\n Spouse</p><h2>Investments</h2>\n None\n <h2>Loans </h2><p>MADE UP BANK &#039;N TRUST: \n Loan received by\n Filer\n </p>`));
  assert.deepEqual([s.year, s.filed, s.name, s.status, s.office, s.place], ["2026", "2025-12-15", "DANA RIVERS", "Incumbent", "County Mayor", "Pickett County"]);
  assert.deepEqual(s.sections, [{ title: "Sources of Income", items: [{ name: "MADE UP BANK & TRUST CO", detail: "Income received by Filer" }, { name: "COUNTY OF PICKETT", detail: "Income received by Spouse" }] }, { title: "Investments", items: [] }, { title: "Loans", items: [{ name: "MADE UP BANK 'N TRUST", detail: "Loan received by Filer" }] }]);
  assert.ok(!JSON.stringify(s).includes("MADE UP LANE"), "the home address is not kept");
  assert.throws(() => parseInterestStatement("<html><body>Session expired</body></html>"), /could not be read/);
  assert.deepEqual(interestYears(Date.parse("2026-12-21T12:00:00Z")), ["2027", "2026", "2025"]);
});

// ---- a stand-in for the Commission's site ----
const asked = [], lists = { "Pickett|2026": [row("DANA RIVERS", "RIVERS", "County Mayor", "11", "101"), row("LEE ORR", "ORR", "County Commission", "12", "102"), row("PAT FOX", "FOX", "County Trustee", "13", "103")] };
const pages = new Map(); // session → the rows its search found
const reply = (status, body = "", headers = {}) => ({ status, ok: status >= 200 && status < 300, text: async () => body, headers: { get: (k) => headers[k.toLowerCase()] || null, getSetCookie: () => (headers["set-cookie"] ? [headers["set-cookie"]] : []) } });
let sessions = 0, down = false;
const site = async (url, opts = {}) => {
  const u = new URL(url), cookie = opts.headers?.cookie || "";
  asked.push(`${opts.method || "GET"} ${u.pathname.replace("/conflict/", "")}${u.search}`);
  if (down) return reply(503, "busy");
  if (u.pathname.endsWith("/search.htm") && opts.method !== "POST") return reply(200, "<form></form>", { "set-cookie": `JSESSIONID=s${++sessions}; Path=/conflict` });
  if (u.pathname.endsWith("/search.htm")) { const f = opts.body; pages.set(cookie, lists[`${f.get("county")}|${f.get("localYear")}`] || []); return reply(302, "", { location: `${CONFLICT}/results.htm` }); }
  if (u.pathname.endsWith("/results.htm")) { const all = pages.get(cookie) || [], p = Number(u.searchParams.get("d-49809-p") || 1); return reply(200, all.length ? listPage(all.slice((p - 1) * 2, p * 2), all.length, (p - 1) * 2 + 1) : "<html>Nothing found to display.</html>"); }
  if (/view_form_8005\.htm$/.test(u.pathname)) { const f = u.searchParams.get("f"); return reply(200, statement(f === "101" ? "DANA RIVERS" : f === "102" ? "LEE ORR" : "PAT FOX", f === "101" ? "<h2>Sources of Income</h2><p>MADE UP BANK &amp; TRUST CO: Income received by Filer</p><h2>Investments</h2> None " : f === "102" ? "<h2>Sources of Income</h2> None <h2>Loans</h2><p>Made Up Bank and Trust Co.: Loan received by Filer</p>" : "<h2>Sources of Income</h2> None ")); }
  return reply(404, "not found");
};
const db = rawDb(), routes = {}, app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes[`${m} ${p}`] = h[h.length - 1]; } });
const call = async (r, { query = {}, body = {} } = {}) => { let code = 200, out; const res = { status: (c) => { code = c; return res; }, json: (x) => { out = x; return res; } }; await routes[r]({ query, body, params: {} }, res); return { code, ...out }; };
let clock = Date.parse("2026-12-21T12:00:00Z");
const interests = registerInterests(app, { db, settingGet, settingSet, counties: { "137": "Pickett", "001": "Anderson" }, fetcher: site, gapMs: 0, background: false, now: () => clock });

test("a county's list is asked for a page at a time with one session, then each statement is read", async () => {
  assert.deepEqual(interests.dueLists().map((l) => `${l.county} ${l.year}`).sort(), ["Anderson 2025", "Anderson 2026", "Anderson 2027", "Pickett 2025", "Pickett 2026", "Pickett 2027"]);
  const r = await interests.run({ only: [{ county: "Pickett", year: "2026" }], statements: 10 });
  assert.deepEqual([r.lists, r.statements, r.errors], [1, 3, []]);
  assert.deepEqual(asked.slice(0, 4), ["GET search.htm", "POST search.htm", "GET results.htm", "GET results.htm?d-49809-p=2"], "the search, its redirect, and the second page");
  const list = await call("get /api/tn/interests/local", { query: { county: "Pickett" } });
  assert.deepEqual(list.rows.map((x) => [x.name, x.position, x.year, x.read, x.items]), [["DANA RIVERS", "County Mayor", "2026", true, 1], ["LEE ORR", "County Commission", "2026", true, 1], ["PAT FOX", "County Trustee", "2026", true, 0]]);
  assert.deepEqual([list.total, list.status.statements, list.status.read, list.status.waiting, list.allCounties], [3, 3, 3, 0, ["Anderson", "Pickett"]]);
  // who names this bank? Written two ways, it is one bank
  const bank = await call("get /api/tn/interests/local", { query: { names: "made up bank" } });
  assert.deepEqual(bank.rows.map((x) => [x.name, x.named]), [["DANA RIVERS", "Sources of Income: MADE UP BANK & TRUST CO"], ["LEE ORR", "Loans: Made Up Bank and Trust Co."]]);
  assert.equal(new Set(db.prepare("SELECT okey FROM tn_interest_item").all().map((x) => x.okey)).size, 1);
  const one = await call("get /api/tn/interests/local/statement", { query: { fid: "101" } });
  assert.deepEqual([one.name, one.office, one.sections[0].items[0].name, one.url], ["DANA RIVERS", "County Mayor", "MADE UP BANK & TRUST CO", `${CONFLICT}/view_form_8005.htm?name=RIVERS&id=11&f=101&v=1`]);
  assert.equal((await call("get /api/tn/interests/local/statement", { query: { fid: "999" } })).code, 404);
  // the app's period: report years 2025 and 2026 fit the 2026 cycle, 2023 and 2024 do not
  assert.equal((await call("get /api/tn/interests/local", { query: { cycle: "2026" } })).total, 3);
  assert.equal((await call("get /api/tn/interests/local", { query: { cycle: "2024" } })).total, 0);
  // several counties picked on the map are asked for together; one county named by itself still wins
  const two = await call("get /api/tn/interests/local", { query: { counties: "Pickett|Anderson" } });
  assert.deepEqual([two.total, two.positions.length], [3, 3]);
  assert.equal((await call("get /api/tn/interests/local", { query: { counties: "Anderson" } })).total, 0);
  assert.equal((await call("get /api/tn/interests/local", { query: { county: "Pickett", counties: "Anderson" } })).total, 3);
});

test("a list is asked for again after a week, an older year once, and a site that is down ends the run", async () => {
  assert.ok(!interests.dueLists().some((l) => l.county === "Pickett" && l.year === "2026"), "just listed");
  clock += 8 * 86_400_000;
  assert.ok(interests.dueLists().some((l) => l.county === "Pickett" && l.year === "2026"), "a week on, it is due again");
  lists["Pickett|2026"].push(row("NEW FILER", "FILER", "City Mayor", "14", "104"));
  const again = await interests.syncList("Pickett", "2026");
  assert.deepEqual([again.listed, again.added], [4, 1], "the three on file are kept, the new one is added");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tn_interest WHERE read_at IS NOT NULL").get().n, 3, "statements already read are not lost");
  down = true; asked.length = 0;
  const r = await interests.run({ lists: 6, statements: 10 });
  assert.equal(r.errors.length, 3, "three refusals in a row and it stops asking");
  assert.ok(asked.length <= 3);
  down = false;
  assert.equal((await call("post /api/tn/interests/local/sync", { body: { county: "Nowhere" } })).code, 400);
});
