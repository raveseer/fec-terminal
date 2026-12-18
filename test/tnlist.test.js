// The state's list of an account's filed reports comes 50 to a page, oldest first. Until December
// 2026 only the first page was read, so a party, a caucus or a long-serving member had no report
// newer than its fiftieth. These tests feed listReports pages in the state's own shape.
import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.TN_PAGE_GAP_MS = "0"; // the pause between pages; the gap between whole requests stays
const { listReports, parseReportList } = await import("../server/tn.js");

const TABLE = "1341904";
const row = (i, { link = true } = {}) => `<tr class="${i % 2 ? "even" : "odd"}">
<td class=""></td>
<td class="">${link ? `<a href="/tncamp/search/pub/report_full.htm?reportId=${40000 + i}">Report ${i}</a>` : `Report ${i} (on paper)`}</td>
<td class="">${i % 7 ? "" : "Y"}</td>
<td class="">01/${String((i % 28) + 1).padStart(2, "0")}/${2004 + Math.floor(i / 6)}</td></tr>`;
// one page as the state sends it: a count, links to the other pages, the table, the export links
function page({ total, from, to, owner = "JACK+-+PAC", id = "3527", noLink = [], banner } = {}) {
  const q = `?owner=${owner}&amp;id=${id}&amp;d-${TABLE}-p=`;
  const rows = []; for (let i = from; i <= to; i++) rows.push(row(i, { link: !noLink.includes(i) }));
  return `<html><body><h1>Reports for JACK - PAC</h1><form class="frame">
  <span class="pagebanner">${banner || `${total} results found, displaying ${from} to ${to}.`}</span><span class="pagelinks">[First / Prev] <strong>1</strong>, <a href="${q}2" title="Go to page 2">2</a> [<a href="${q}2">Next</a>]</span>
<table class="responsive" id="results">
<thead>
<tr>
<th class="sortable">
<a href="?owner=${owner}&amp;d-${TABLE}-o=2&amp;id=${id}&amp;d-${TABLE}-s=0&amp;d-${TABLE}-p=1">Election</a></th>
<th class="sortable">
<a href="?owner=${owner}&amp;d-${TABLE}-o=2&amp;id=${id}&amp;d-${TABLE}-s=1&amp;d-${TABLE}-p=1">Report Name</a></th>
<th class="sortable">
<a href="?owner=${owner}&amp;d-${TABLE}-o=2&amp;id=${id}&amp;d-${TABLE}-s=2&amp;d-${TABLE}-p=1">A</a></th>
<th class="sortable">
<a href="?owner=${owner}&amp;d-${TABLE}-o=2&amp;id=${id}&amp;d-${TABLE}-s=3&amp;d-${TABLE}-p=1">Submitted On</a></th></tr></thead>
<tbody>
${rows.join("\n")}</tbody></table><div class="exportlinks">Export options:
<a href="?owner=${owner}&amp;d-${TABLE}-e=1&amp;id=${id}&amp;6578706f7274=1"><span class="export csv">CSV </span></a></div></form></body></html>`;
}
const HOME = "<html><body><h1>Search for Candidates and PACs</h1><form></form></body></html>";

// A stand-in for the state's site: `pages(n)` gives the list page n; every request is written down.
const realFetch = globalThis.fetch;
let asked = [], pages = () => HOME;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  asked.push(`${opts.method || "GET"} ${u.pathname.replace("/tncamp", "")}${u.search}`);
  let body = "<html><body>ok</body></html>";
  if (u.pathname.endsWith("/replist.htm")) body = pages(Number(u.searchParams.get(`d-${TABLE}-p`) || 1), u);
  return { status: 200, headers: { get: (h) => (h === "set-cookie" ? 'JSESSIONID="abc123"; Path=/tncamp' : null) }, arrayBuffer: async () => Buffer.from(body, "latin1") };
};
after(() => { globalThis.fetch = realFetch; });
const listed = () => asked.filter((a) => a.includes("/replist.htm"));
const use = (fn) => { asked = []; pages = fn; };

test("one page of the list: the count, the rows and the number its paging links carry", () => {
  const p = parseReportList(page({ total: 62, from: 1, to: 50 }));
  assert.equal(p.total, 62);
  assert.equal(p.shown, 50);
  assert.equal(p.rows.length, 50);
  assert.equal(p.tableId, TABLE);
  assert.deepEqual(p.headers, ["Election", "Report Name", "A", "Submitted On"]);
  assert.deepEqual(p.rows[0], { cells: ["", "Report 1", "", "01/02/2004"], links: ["/tncamp/search/pub/report_full.htm?reportId=40001"], reportId: "40001" });
  assert.equal(parseReportList("<html><body>nothing here</body></html>"), null);
  assert.equal(parseReportList(page({ from: 1, to: 1, banner: "One result found." })).total, 1);
  assert.equal(parseReportList(page({ from: 1, to: 3, banner: "1,203 results found, displaying 1 to 50." })).total, 1203);
});

test("a list of 62 reports is read to its second page", async () => {
  use((n) => (n === 1 ? page({ total: 62, from: 1, to: 50 }) : page({ total: 62, from: 51, to: 62 })));
  const r = await listReports("3527", "JACK - PAC");
  assert.equal(r.rows.length, 62, "all 62, not the first 50");
  assert.equal(r.total, 62);
  assert.equal(r.note, undefined);
  assert.equal(r.partial, undefined);
  assert.equal(r.rows[61].reportId, "40062", "the newest report is the last row of the last page");
  assert.deepEqual(listed(), ["GET /public/replist.htm?id=3527&owner=JACK%20-%20PAC", `GET /public/replist.htm?id=3527&owner=JACK%20-%20PAC&d-${TABLE}-p=2`]);
});

test("a party's long list is read across every page, and a short list asks once", async () => {
  use((n) => page({ total: 131, from: (n - 1) * 50 + 1, to: Math.min(n * 50, 131) }));
  const long = await listReports("272", "TENNESSEE DEMOCRATIC PARTY");
  assert.equal(long.rows.length, 131);
  assert.equal(new Set(long.rows.map((x) => x.reportId)).size, 131, "no report twice");
  assert.equal(listed().length, 3);

  use(() => page({ from: 1, to: 12, banner: "12 results found, displaying all results." }));
  const short = await listReports("5717", "LAMBERTH PAC");
  assert.equal(short.rows.length, 12);
  assert.equal(short.note, undefined);
  assert.equal(listed().length, 1, "no second request for a list that fits on one page");
});

test("a row without a link to its report is counted as shown, so the paging still ends", async () => {
  use((n) => (n === 1 ? page({ total: 55, from: 1, to: 50, noLink: [7, 8] }) : page({ total: 55, from: 51, to: 55 })));
  const r = await listReports("132", "HOUSE REPUBLICAN CAUCUS");
  assert.equal(r.rows.length, 53, "55 listed, two of them on paper with nothing to open");
  assert.equal(r.note, undefined, "nothing is missing: the state's count includes the two");
  assert.equal(listed().length, 2);
});

test("a later page that does not come back leaves a note, never a list that looks whole", async () => {
  use((n) => (n === 1 ? page({ total: 62, from: 1, to: 50 }) : HOME));
  const lost = await listReports("3527", "JACK - PAC");
  assert.equal(lost.rows.length, 50);
  assert.equal(lost.partial, true);
  assert.match(lost.note, /Only 50 of 62 reports could be listed: page 2 did not come back/);

  use(() => page({ total: 62, from: 1, to: 50 })); // the site ignores the page number
  const same = await listReports("3527", "JACK - PAC");
  assert.equal(same.rows.length, 50, "the repeated page is not counted twice");
  assert.equal(same.partial, true);
  assert.match(same.note, /page 2 repeated an earlier page/);
});

test("a bounce to the search page and an account with nothing on file read as before", async () => {
  use(() => HOME);
  const bounced = await listReports("3527", "JACK - PAC");
  assert.deepEqual(bounced.rows, []);
  assert.match(bounced.note, /bounced the report request/);

  use(() => "<html><body><h1>Reports for NOBODY</h1><p>Nothing found to display.</p></body></html>");
  const empty = await listReports("99", "NOBODY");
  assert.deepEqual(empty.rows, []);
  assert.match(empty.note, /No report table found/);
});
