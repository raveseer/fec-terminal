// Run with: npm test   (node's built-in runner; uses a throwaway DATA_DIR, never the real store)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fec-test-"));
const db = await import("../server/db.js");
const { entityFromRow } = await import("../server/tn.js");

test("cache: live hit, expiry, and stale fallback", async () => {
  db.cacheSet("k1", { v: 1 }, 30);
  assert.deepEqual(db.cacheGet("k1"), { v: 1 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(db.cacheGet("k1"), null, "expired rows are not served as hits");
  const stale = db.cacheGetStale("k1");
  assert.deepEqual(stale.value, { v: 1 }, "but remain readable as an explicit stale fallback");
  assert.equal(stale.expired, true);
});

const row = (i, over = {}) => ({ source: "fec", subId: `s${i}`, donorKey: "HASLAM JAMES A III|TN", donorName: "HASLAM, JAMES A. III",
  employer: "PILOT TRAVEL CENTERS", state: "TN", recipientId: "C1", recipientName: "CMTE ONE", cycle: "2026", date: "2026-01-02", amount: 100, ...over });

test("donor search: token match in any order, memo rows excluded, results track new writes", () => {
  db.contribUpsertMany([row(1), row(2, { amount: 250 }), row(3, { memo: true, amount: 9999 }),
    row(4, { donorKey: "SMITH JOHN|TN", donorName: "SMITH, JOHN", employer: "FEDEX CORP", amount: 40 })]);
  const g = db.contribDonorGroups({ q: "james haslam" });
  assert.equal(g.length, 1);
  assert.equal(g[0].total, 350);
  assert.equal(g[0].count, 2);
  // memoized result must not hide a later write
  db.contribUpsertMany([row(5, { amount: 50 })]);
  assert.equal(db.contribDonorGroups({ q: "james haslam" })[0].total, 400);
  // callers get their own copy
  const a = db.contribDonorGroups({ q: "smith" }); a[0].total = -1;
  assert.equal(db.contribDonorGroups({ q: "smith" })[0].total, 40);
});

test("employer rollup and stats agree with the rows", () => {
  const f = db.contribFieldAgg({ q: "fedex", field: "employer" });
  assert.equal(f.totals.count, 1);
  assert.equal(f.totals.total, 40);
  assert.equal(f.variants[0].value, "FEDEX CORP");
  const s = db.contribStats();
  assert.equal(s.rows, 5);
  assert.equal(s.donors, 2);
});

test("superseded-report purge deletes exactly the prefix", () => {
  db.contribUpsertMany([row("x", { source: "tn", subId: "123:c0" }), row("y", { source: "tn", subId: "123:c1" }), row("z", { source: "tn", subId: "1234:c0" })]);
  db.contribDeleteBySubIdPrefix("tn", "123:");
  const left = db.contribDonorRows("HASLAM JAMES A III|TN").filter((r) => r.source === "tn").map((r) => r.subId);
  assert.deepEqual(left, ["1234:c0"]);
});

test("TREF result row -> directory entity -> local search", () => {
  const headers = ["Salutation", "First Name", "Last Name", "Address 1", "Address 2", "City", "State", "Zip", "Phone", "Email",
    "Treasurer Name", "Treasurer City", "Party Affliation", "Office Sought", "District", "Primary", "General", "Election Year", "Created", "Closed"];
  const cand = entityFromRow(headers, ["Rep.", "REBECCA KEEFAUVER", "ALEXANDER", "P.O. BOX 901", "", "JONESBOROUGH", "TN", "37659", "", "",
    "WADE FARMER", "JOHNSON CITY", "Republican", "House of Representatives", "07", "08/06/2026 (W)", "", "2026", "", ""], "8022");
  assert.equal(cand.name, "ALEXANDER, REBECCA KEEFAUVER");
  assert.equal(cand.kind, "candidate");
  const pac = entityFromRow(headers, ["", "", "INNOVATIVE HEALTH CARE PAC", "730 COOL SPRINGS BLVD.", "", "FRANKLIN", "TN", "37067", "", "",
    "MATTHEW NESS", "", "None", "", "", "", "", "", "", ""], "3483");
  assert.equal(pac.kind, "pac");
  assert.equal(entityFromRow(headers, ["", "", "NO ID PAC"], null), null);
  db.tnEntityUpsertMany([cand, pac]);
  assert.equal(db.tnEntitySearch({ q: "health" }).total, 1, "substring match on name");
  assert.equal(db.tnEntitySearch({ q: "farmer" }).rows[0].tnId, "8022", "treasurer is searchable");
  assert.equal(db.tnEntitySearch({ zip: "376", winner: "primary" }).total, 1);
  assert.equal(db.tnEntitySearch({ district: "7", office: "House of Representatives" }).total, 1, "district matches with or without zero padding");
  // a thinner re-upsert must not blank stored fields
  db.tnEntityUpsertMany([{ tnId: "8022", year: "2026", name: "ALEXANDER, REBECCA KEEFAUVER" }]);
  assert.equal(db.tnEntitySearch({ q: "alexander" }).rows[0].treasurer, "WADE FARMER");
});

const { parseDonorName, identityKeys, mergeDonorGroups } = await import("../server/identity.js");

test("donor identity: titles ignored, suffixes and middle names respected", () => {
  assert.deepEqual(parseDonorName("HASLAM, JAMES A. MR. III"), { person: true, last: "HASLAM", first: "JAMES", given: "JAMES A", suffix: "III" });
  assert.equal(parseDonorName("TRACTOR SUPPLY COMPANY POLITICAL ACTION COMMITTEE").org, "TRACTOR SUPPLY");
  const share = (a, b) => identityKeys(a).some((k) => identityKeys(b).includes(k));
  assert.ok(share({ name: "HASLAM, JAMES A. III", state: "TN" }, { name: "HASLAM, JAMES A. MR. III", state: "TN" }), "courtesy title only");
  assert.ok(!share({ name: "SMITH, JOHN", state: "TN" }, { name: "SMITH, JOHN A", state: "TN" }), "middle initial differs and no ZIP → not merged");
  const one = new Map([["SMITH|JOHN||37660", new Set(["A"])]]);
  assert.ok(identityKeys({ name: "SMITH, JOHN", state: "TN", zip: "37660" }, one).some((k) => identityKeys({ name: "SMITH, JOHN A", state: "TN", zip: "376601234" }, one).includes(k)), "same first name + same ZIP, one initial on file");
  assert.ok(!share({ name: "SMITH, JOHN JR", state: "TN", zip: "37660" }, { name: "SMITH, JOHN SR", state: "TN", zip: "37660" }), "father and son stay separate");
  assert.ok(!share({ name: "SMITH, JOHN", state: "TN", zip: "37660" }, { name: "SMITH, JOHN", state: "GA", zip: "30301" }), "same name, different place");
});

test("donor identity: groups merge transitively and keep the largest record's fields", () => {
  const out = mergeDonorGroups([
    { name: "SMITH, JOHN MR.", st: "TN", zip: "37660", total: 100, n: 1 },
    { name: "SMITH, JOHN", st: "TN", zip: "", total: 500, n: 2 },
    { name: "SMITH, JOHN A", st: "TN", zip: "37660", total: 50, n: 1 },
    { name: "JONES, MARY", st: "TN", zip: "37660", total: 10, n: 1 },
  ], { weight: (g) => g.total, combine: (a, b) => { a.total += b.total; a.n += b.n; } });
  assert.equal(out.length, 2);
  const smith = out.find((g) => g.name.startsWith("SMITH"));
  assert.equal(smith.total, 650);
  assert.equal(smith.variants, 3);
  assert.equal(smith.name, "SMITH, JOHN", "largest member is the display record");
});

test("donor identity: conflicting middle initials at one ZIP stay separate", () => {
  const out = mergeDonorGroups([
    { name: "EUBANK, MICHAEL A.", st: "TN", zip: "37027", total: 300 },
    { name: "EUBANK, MICHAEL C.", st: "TN", zip: "37027", total: 200 },
    { name: "EUBANK, MICHAEL", st: "TN", zip: "37027", total: 100 },
  ], { weight: (g) => g.total, combine: (a, b) => { a.total += b.total; } });
  assert.equal(out.length, 3, "two different initials → the bare name cannot be assigned to either");
});

test("stored Tennessee rows are re-derived from the kept report, and only when the name still matches", () => {
  db.tnReportDetailSave("900001", "777", { totals: {}, meta: {}, expenditures: [], contribs: [
    { name: "AAGARD , JERRY", contributor: "AAGARD , JERRY | 822 HWY 32 | POWELL , WY 82435 | Retired | Retired", amount: 1.75, date: "05/15/2026" },
    { name: "SOMEONE , ELSE", contributor: "SOMEONE , ELSE | 1 MAIN ST | JOHNSON CITY , TN 37601 | Nurse | Ballad Health", amount: 50, date: "05/16/2026" },
  ] });
  // as stored before the contributor line was parsed: state TN, nothing else
  db.contribUpsertMany([
    { source: "tn", subId: "900001:c0", donorKey: "AAGARD JERRY|TN", donorName: "AAGARD , JERRY", state: "TN", recipientId: "777", cycle: "2026", date: "2026-05-15", amount: 1.75 },
    { source: "tn", subId: "900001:c1", donorKey: "A DIFFERENT PERSON|TN", donorName: "A DIFFERENT PERSON", state: "TN", recipientId: "777", cycle: "2026", date: "2026-05-16", amount: 50 },
  ]);
  const derive = (c) => {
    const seg = c.contributor.split("|").map((x) => x.trim()), m = seg[2].match(/^(.*?)\s*,\s*([A-Z]{2})\s+(\d{5})/);
    const name = c.name.replace(/\s+,/g, ",");
    return { name, state: m[2], city: m[1], zip: m[3], occupation: seg[3], employer: seg[4], entityType: "IND", donorKey: `${name.replace(/[^A-Z ]/g, "")}|${m[2]}` };
  };
  const r = db.tnLedgerRederive(derive);
  assert.equal(r.changed, 1);
  assert.equal(r.mismatched, 1, "a row whose name no longer matches entry i of the report is left alone");
  const place = db.contribPlace({ zips: ["82435"], state: "", limit: 10 });
  assert.ok(JSON.stringify(place).includes("AAGARD"), "the Wyoming donor is now found by ZIP");
  assert.equal(db.tnLedgerRederive(derive).changed, 0, "running it again changes nothing");
});

test("an amended state report replaces the original even when the state no longer lists it", () => {
  const list = db.rawDb().prepare("INSERT INTO tn_report_list (tn_id, report_id, election, report_name, amended, submitted, fetched_at) VALUES (?, ?, ?, ?, ?, ?, 1)");
  list.run("900", "500", "2026", "2nd Quarter 2026", "Y", "07/11/2026");
  list.run("900", "501", "2026", "2nd Quarter 2026", "Y", "07/27/2026");
  list.run("900", "502", "2026", "3rd Quarter 2026", null, "10/13/2026");
  list.run("900", "400", "2024", "2nd Quarter 2026", null, "07/11/2024"); // another election
  list.run("901", "600", "2026", "2nd Quarter 2026", null, "07/10/2026");
  list.run("901", "601", "2026", "2nd Quarter 2026", "Y", "07/13/2026"); // the newer one is not stored yet
  const gift = (rid, i, amount, id = "900") => ({ source: "tn", subId: `${rid}:c${i}`, donorKey: "AMENDED DONOR|TN", donorName: "DONOR, AMENDED", state: "TN", recipientId: id, cycle: "2026", date: "2026-05-01", amount });
  db.contribUpsertMany([gift("500", 0, 100), gift("500", 1, 50), gift("501", 0, 100), gift("501", 1, 60), gift("502", 0, 5), gift("400", 0, 7), gift("600", 0, 9, "901")]);
  const old = db.tnSupersededReports();
  assert.deepEqual(old.map((r) => [r.reportId, r.replacedBy]), [["500", "501"]]);
  assert.deepEqual(db.tnSupersededReports("901"), [], "nothing is removed until its replacement is there");
  assert.equal(db.contribDeleteBySubIdPrefix("tn", "500:"), 2);
  assert.equal(db.contribDonorGroups({ q: "amended" })[0].total, 181);
  assert.deepEqual(db.tnSupersededReports(), []);
});
