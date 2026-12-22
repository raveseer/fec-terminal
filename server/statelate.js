// State late reports: the interim reports state candidates and PACs file with the Registry of Election
// Finance in the last ten days before an election. The Registry's search page loads its whole list as
// data in one request, and each report carries what the filer typed into the form's boxes, so nothing is
// scanned: the text goes to the reader as it is.
//
// These reports are held under one stand-in "source" beside the county portals so they use the same
// queue and review screen. Every gift in them is also in the candidate's full state report, which the
// app reads from the state itself, so a late gift is never added to any total here: once read it is
// marked as counted elsewhere (`repeat`), the same standing a county gift has when a later report
// repeats it.
export const STATE_LATE = "statelate";
export const LATE_URL = "https://becf-1123.app.tn.gov";
export const COUNTED_BY_STATE = "counted_in_state_reports";
export const lateDocId = (id) => `SL${String(id).toUpperCase()}`;
export const lateIdOf = (docId) => String(docId).replace(/^SL/, "");

// a box left empty in every way people leave one empty
export const typedBlank = (t) => {
  const s = String(t ?? "").replace(/\s+/g, " ").trim().replace(/[.!\s]+$/, "");
  return !s.replace(/[\s.\-–—_*/\\,;:0$]/g, "") || /^(n[\s\/\\.?-]*a|none|no|nil|null|zero|not applicable|nothing|nothing to report|none to report|no (direct |in.?kind )?(contributions?|loans?|activity|expenditures?|obligations?)( received| made)?( to report)?)$/i.test(s);
};
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const two = (n) => String(n).padStart(2, "0");
// "Oct 29, 2022" as typed on the form → 2022-10-29
export function enteredDate(s) {
  const m = String(s || "").match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/), mo = m && MONTHS[m[1].toLowerCase()];
  return mo && Number(m[2]) >= 1 && Number(m[2]) <= 31 ? `${m[3]}-${two(mo)}-${two(m[2])}` : null;
}
// "Fri, 28 Oct 2022 03:04:05 GMT" → the day it was in Nashville
export function loadedDate(s) {
  const t = Date.parse(String(s || ""));
  if (Number.isNaN(t)) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const text = (v) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, 20_000) : "");
// The Registry's answer → one entry per report. The filer's own address, phone number and signature are
// in the answer too and are left behind: nothing here needs them.
export function parseLateList(json) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(json?.data) ? json.data : []) {
    const id = String(r?.sourceInfo?.formstack_unique_id ?? "").trim(), f = r?.formInfo || {}, name = String(f.candidate_or_committee_name ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
    if (!/^[A-Za-z0-9]{4,40}$/.test(id) || !name || seen.has(id) || String(r?.sourceInfo?.active ?? "Y").toUpperCase() === "N") continue;
    seen.add(id);
    out.push({ id, name, entered: enteredDate(f.date), submitted: loadedDate(r.loadDate) || enteredDate(f.date),
      body: { contributions: text(f.direct_contributions), inkind: text(f.in_kind_contributions), loans: text(f.loans), expenditures: text(f.expenditures), obligations: text(f.obligations) } });
  }
  return out;
}
// no money in listed at all: nothing for the reader to do
export const lateEmpty = (body) => ["contributions", "inkind", "loans"].every((k) => typedBlank(body?.[k]));
