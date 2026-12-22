// Congress, as it bears on Tennessee.
//
//   Votes        every House and Senate roll call, with how Tennessee's members voted (the Clerk of the House and
//                the Senate publish each vote as a small file)
//   Disclosures  the list of financial disclosure reports filed with the House by Tennessee's members and candidates,
//                each linked to its PDF. The Senate's reports sit behind an agreement a visitor must tick, so the app
//                does not gather them; the page links to the Senate's site instead.
//   Lobbyists    the gifts federal lobbyists and their firms report twice a year on form LD-203, kept where the money
//                went to a Tennessee member, candidate or committee. Read from the files the House Clerk publishes of
//                those same reports.
//
// Everything is asked for slowly, a few minutes out of every half hour, and kept.
import { entries, read } from "./xlsx.js";
import { orgKey, tidy } from "./paid.js";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const HOUSE = "https://clerk.house.gov", SENATE = "https://www.senate.gov", HOUSE_FD = "https://disclosures-clerk.house.gov", LC = "https://disclosurespreview.house.gov/data/LC";
export const MEMBERS_URL = "https://unitedstates.github.io/congress-legislators/legislators-current.json";
export const SENATE_EFD = "https://efdsearch.senate.gov/search/";
// LDA.gov, the Senate's site for the same LD-203 reports. Its terms (accepted by this app's owner) ask that the day the
// data were retrieved is given, and that this sentence is shown wherever the data are:
export const LDA = "https://lda.gov/api/v1", LDA_CITE = "Senate Office of Public Records cannot vouch for the data or analyses derived from these data after the data have been retrieved from LDA.gov.";
const LDA_UA = "fec-terminal/4.2 (personal campaign-finance research)";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (v) => Math.round((Number(v) || 0) * 100) / 100;
const unesc = (s) => String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#0?39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const tag = (xml, name) => { const m = String(xml || "").match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)); return m ? unesc(m[1].replace(/<[^>]+>/g, " ")) : ""; };
const all = (xml, name) => [...String(xml || "").matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]);
// "21-Dec-2026", "December 20, 2026, 03:01 AM" or "9/7/2026" as 2026-12-21
export const dayOf = (s) => {
  const t = String(s || ""), a = t.match(/\b(\d{1,2})-([A-Za-z]{3})[a-z]*-(\d{4})\b/), b = t.match(/\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})\b/), c = t.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/), iso = t.match(/\b(\d{4})-(\d\d)-(\d\d)\b/);
  const pad = (n) => String(n).padStart(2, "0"), mon = (m) => MONTHS.indexOf(m.toLowerCase().slice(0, 3)) + 1;
  if (iso) return iso[0];
  if (a && mon(a[2])) return `${a[3]}-${pad(mon(a[2]))}-${pad(a[1])}`;
  if (b && mon(b[1])) return `${b[3]}-${pad(mon(b[1]))}-${pad(b[2])}`;
  return c ? `${c[3]}-${pad(c[1])}-${pad(c[2])}` : "";
};
export const congressOf = (year) => ({ congress: Math.floor((Number(year) - 1789) / 2) + 1, session: Number(year) % 2 ? 1 : 2 });

// ---- the files as they are published ----
// one House roll call; null when the Clerk answers with its "no such roll" page
export function parseHouseVote(xml) {
  if (!/<rollcall-vote>/.test(String(xml || ""))) return null;
  const meta = (String(xml).match(/<vote-metadata>([\s\S]*?)<\/vote-metadata>/) || [])[1] || "", totals = (meta.match(/<totals-by-vote>([\s\S]*?)<\/totals-by-vote>/) || [])[1] || "";
  const votes = [...String(xml).matchAll(/<recorded-vote>\s*<legislator([^>]*)>([\s\S]*?)<\/legislator>\s*<vote>([^<]*)<\/vote>/g)].map((m) => ({ id: (m[1].match(/name-id="([^"]*)"/) || [])[1] || "", name: unesc(m[2]), party: (m[1].match(/party="([^"]*)"/) || [])[1] || "", state: (m[1].match(/state="([^"]*)"/) || [])[1] || "", vote: unesc(m[3]) }));
  const date = dayOf(tag(meta, "action-date"));
  return { congress: tag(meta, "congress"), session: tag(meta, "session"), year: date.slice(0, 4), number: Number(tag(meta, "rollcall-num")), date, question: tag(meta, "vote-question"), type: tag(meta, "vote-type"), result: tag(meta, "vote-result"), bill: tag(meta, "legis-num"), title: tag(meta, "vote-desc") || tag(meta, "amendment-author"),
    yeas: Number(tag(totals, "yea-total")) || 0, nays: Number(tag(totals, "nay-total")) || 0, present: Number(tag(totals, "present-total")) || 0, absent: Number(tag(totals, "not-voting-total")) || 0, votes };
}
// the highest roll number on the House's index page for a year
export const parseHouseIndex = (html) => Math.max(0, ...[...String(html || "").matchAll(/rollnumber=(\d+)/gi)].map((m) => Number(m[1])));
// the Senate's list of votes for one session
export function parseSenateMenu(xml) {
  return { congress: tag(xml, "congress"), session: tag(xml, "session"), year: tag(xml, "congress_year"), votes: all(xml, "vote").map((v) => ({ number: Number(tag(v, "vote_number")), date: tag(v, "vote_date"), issue: tag(v, "issue"), question: tag(v, "question"), result: tag(v, "result"), yeas: Number(tag(v, "yeas")) || 0, nays: Number(tag(v, "nays")) || 0, title: tag(v, "title") })).filter((v) => v.number > 0) };
}
export function parseSenateVote(xml) {
  if (!/<roll_call_vote>/.test(String(xml || ""))) return null;
  const count = (String(xml).match(/<count>([\s\S]*?)<\/count>/) || [])[1] || "", doc = (String(xml).match(/<document>([\s\S]*?)<\/document>/) || [])[1] || "", date = dayOf(tag(xml, "vote_date"));
  return { congress: tag(xml, "congress"), session: tag(xml, "session"), year: tag(xml, "congress_year") || date.slice(0, 4), number: Number(tag(xml, "vote_number")), date, question: tag(xml, "vote_question_text") || tag(xml, "question"), type: tag(xml, "majority_requirement"), result: tag(xml, "vote_result"), bill: tag(doc, "document_name"), title: tag(xml, "vote_title") || tag(xml, "vote_document_text"),
    yeas: Number(tag(count, "yeas")) || 0, nays: Number(tag(count, "nays")) || 0, present: Number(tag(count, "present")) || 0, absent: Number(tag(count, "absent")) || 0,
    votes: all(xml, "member").map((m) => ({ id: tag(m, "lis_member_id"), name: `${tag(m, "last_name")}, ${tag(m, "first_name")}`.replace(/^, |, $/g, ""), party: tag(m, "party"), state: tag(m, "state"), vote: tag(m, "vote_cast") })) };
}
// the House's yearly list of financial disclosure reports: tab-separated, with a heading row
const FD_KIND = { P: "Stock or other trade (periodic transaction report)", O: "Annual report", C: "Candidate’s report", A: "Amended report", X: "Request for more time", D: "Notice: under the reporting threshold", W: "Notice: candidacy withdrawn", H: "New filer’s report", T: "Final report on leaving", E: "Report", G: "Report", B: "Report" };
export function parseFdIndex(txt) {
  const lines = String(txt || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean), head = (lines.shift() || "").split("\t").map((h) => h.trim().toLowerCase()), at = (n) => head.indexOf(n);
  if (at("docid") < 0 || at("last") < 0) throw new Error("The House's list of disclosure reports is not laid out as expected.");
  return lines.map((l) => l.split("\t")).map((c) => ({ prefix: (c[at("prefix")] || "").trim(), last: (c[at("last")] || "").trim(), first: (c[at("first")] || "").trim(), suffix: (c[at("suffix")] || "").trim(), type: (c[at("filingtype")] || "").trim(), seat: (c[at("statedst")] || "").trim(), year: (c[at("year")] || "").trim(), filed: dayOf(c[at("filingdate")] || ""), doc: (c[at("docid")] || "").trim() })).filter((r) => r.doc);
}
export const fdKind = (t) => FD_KIND[t] || `Report (type ${t})`;
export const fdUrl = (r) => `${HOUSE_FD}/public_disc/${r.type === "P" ? "ptr-pdfs" : "financial-pdfs"}/${r.year}/${r.doc}.pdf`;
// one LD-203 report as the House Clerk publishes it
export function parseLd203(xml) {
  if (!/<CONTRIBUTIONDISCLOSURE>/.test(String(xml || ""))) return null;
  const lobbyist = [tag(xml, "lobbyistFirstName"), tag(xml, "lobbyistMiddleName"), tag(xml, "lobbyistLastName"), tag(xml, "lobbyistSuffix")].filter(Boolean).join(" ");
  return { filer: tag(xml, "filerType") === "L" ? "lobbyist" : "firm", registrant: tag(xml, "organizationName"), house: tag(xml, "houseRegID"), lobbyist, last: tag(xml, "lobbyistLastName"), first: tag(xml, "lobbyistFirstName"), year: tag(xml, "reportYear"), period: /^M/i.test(tag(xml, "reportType")) ? "mid-year" : "year-end", amended: /true/i.test(tag(xml, "amendment")), signed: dayOf(tag(xml, "signedDate")),
    items: all(xml, "contribution").map((c) => ({ kind: tag(c, "type"), contributor: tag(c, "contributorName"), payee: tag(c, "payeeName"), honoree: tag(c, "recipientName"), amount: Number(tag(c, "amount")) || 0, date: dayOf(tag(c, "date")) })).filter((i) => i.payee || i.honoree) };
}
// The same report as LDA.gov's API gives it, in the shape parseLd203 gives for the House's file.
export function parseLdaReport(r) {
  const l = r?.lobbyist || null, type = String(r?.filing_type || "");
  return { uuid: String(r?.filing_uuid || ""), filer: r?.filer_type === "lobbyist" ? "lobbyist" : "firm", registrant: String(r?.registrant?.name || ""), house: r?.registrant?.house_registrant_id != null ? String(r.registrant.house_registrant_id) : "",
    lobbyist: l ? [l.first_name, l.middle_name, l.last_name, l.suffix_display || l.suffix].filter(Boolean).join(" ") : "", last: String(l?.last_name || ""), first: String(l?.first_name || ""), year: String(r?.filing_year || ""),
    period: /^M/i.test(type) ? "mid-year" : "year-end", amended: /A$/i.test(type), signed: /^\d{4}-\d\d-\d\d/.test(String(r?.dt_posted || "")) ? String(r.dt_posted).slice(0, 10) : "", link: /^https:\/\/lda\.gov\//.test(String(r?.filing_document_url || "")) ? r.filing_document_url : "",
    items: (Array.isArray(r?.contribution_items) ? r.contribution_items : []).map((c) => ({ kind: String(c.contribution_type_display || c.contribution_type || ""), contributor: String(c.contributor_name || ""), payee: String(c.payee_name || ""), honoree: String(c.honoree_name || ""), amount: Number(c.amount) || 0, date: dayOf(c.date) })).filter((i) => i.payee || i.honoree) };
}
// Which report this is a version of: who filed it, for which year and half. The House's file and LDA.gov both carry the
// House's number for the registrant, so one report read from both, and a report and its amendment, share this key.
export function filingKey(r) {
  const flat = (v) => String(v || "").toUpperCase().normalize("NFD").replace(/[^A-Z ]+/g, "").replace(/\s+/g, " ").trim();
  return `${r.house ? `H${r.house}` : orgKey(r.registrant) || flat(r.registrant)}|${r.filer === "lobbyist" ? `${flat(r.last)} ${flat(r.first).slice(0, 1)}`.trim() : "FIRM"}|${r.year}|${r.period}`;
}
// Of the versions of one report on file ([{ src, doc, posted, amended }]), the one that stands: the newest; an
// amendment before the report it amends when both carry one date; LDA.gov's copy before the House's when they are
// the same report. Every other version is kept but not counted.
export function standing(versions) {
  return [...versions].sort((a, b) => String(b.posted || "").localeCompare(String(a.posted || "")) || (b.amended ? 1 : 0) - (a.amended ? 1 : 0) || (b.src === "lda" ? 1 : 0) - (a.src === "lda" ? 1 : 0) || String(b.doc).localeCompare(String(a.doc)))[0] || null;
}
// Who in Tennessee a reported gift benefits, if anyone. `people` are sitting members [{ id, name, last, firsts }];
// `committees` is Map(orgKey → { id, name }). A committee counts by its whole name. A person counts only when a first
// name stands right beside the last name ("Rep. Dana Rivers", "Rivers, Dana"), and not when the filer tagged another
// state ("(R-MO)"): a shared last name, or two names that merely appear in one sentence, are not enough.
export function tennesseeMatcher(people, committees, home = "TN") {
  const plain = (s) => String(s || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f.'’]/g, "").replace(/[^A-Z ]+/g, " ").replace(/\s+/g, " ").trim();
  const byLast = new Map();
  for (const p of people) { const last = plain(p.last); if (last) (byLast.get(last) || byLast.set(last, []).get(last)).push({ ...p, firsts: (p.firsts || []).map(plain).filter((f) => f.length > 1) }); }
  const elsewhere = (text) => { const m = String(text || "").match(/\(\s*[RDI]\s*[-–,]\s*([A-Z]{2})\b/i); return !!m && m[1].toUpperCase() !== home; };
  return ({ payee, honoree }) => {
    const k = orgKey(payee);
    if (k && committees.has(k)) { const c = committees.get(k); return { id: c.id, name: c.name, how: "the committee paid" }; }
    for (const text of [honoree, payee]) {
      if (elsewhere(text)) continue;
      const words = plain(text).split(" ");
      for (let i = 0; i < words.length; i++) for (const p of byLast.get(words[i]) || []) {
        const first = (w) => !!w && p.firsts.includes(w);
        if (first(words[i - 1]) || (first(words[i - 2]) && (words[i - 1] || "").length <= 2) || first(words[i + 1])) return { id: p.id, name: p.name, how: text === honoree ? "the person named" : "a name in the committee paid" };
      }
    }
    return null;
  };
}

// =====================================================================================
export function registerCongress(app, { db, settingGet, settingSet, fetcher = fetch, gapMs = Number(process.env.CONGRESS_GAP_MS || 1000), ldaGapMs = Number(process.env.LDA_GAP_MS || 5000), background = true, now = Date.now, state: ST = "TN", firstYear = null }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS us_member (bioguide TEXT PRIMARY KEY, lis TEXT, fec TEXT, name TEXT, last TEXT, firsts TEXT, chamber TEXT, district TEXT, party TEXT, fetched_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS us_vote (chamber TEXT NOT NULL, year TEXT NOT NULL, number INTEGER NOT NULL, congress TEXT, session TEXT, date TEXT, question TEXT, bill TEXT, title TEXT, result TEXT, yeas INTEGER, nays INTEGER, present INTEGER, absent INTEGER, url TEXT, PRIMARY KEY (chamber, year, number));
    CREATE INDEX IF NOT EXISTS idx_us_vote_date ON us_vote(date);
    CREATE TABLE IF NOT EXISTS us_vote_cast (chamber TEXT NOT NULL, year TEXT NOT NULL, number INTEGER NOT NULL, member TEXT NOT NULL, name TEXT, party TEXT, vote TEXT, PRIMARY KEY (chamber, year, number, member));
    CREATE INDEX IF NOT EXISTS idx_us_cast_member ON us_vote_cast(member);
    CREATE TABLE IF NOT EXISTS us_disclosure (chamber TEXT NOT NULL, year TEXT NOT NULL, doc TEXT NOT NULL, kind TEXT, name TEXT, last TEXT, seat TEXT, member INTEGER, filed TEXT, url TEXT, PRIMARY KEY (chamber, year, doc));
    CREATE TABLE IF NOT EXISTS us_ld203 (id INTEGER PRIMARY KEY, file TEXT NOT NULL, doc TEXT, year TEXT, period TEXT, filer TEXT, registrant TEXT, lobbyist TEXT, contributor TEXT, payee TEXT, honoree TEXT, amount REAL, date TEXT, kind TEXT, tn TEXT, tn_name TEXT, how TEXT);
    CREATE INDEX IF NOT EXISTS idx_ld203_tn ON us_ld203(tn);
    CREATE INDEX IF NOT EXISTS idx_ld203_file ON us_ld203(file);
    CREATE TABLE IF NOT EXISTS us_ld203_report (src TEXT NOT NULL, doc TEXT NOT NULL, filing TEXT NOT NULL, posted TEXT, amended INTEGER DEFAULT 0, file TEXT, PRIMARY KEY (src, doc));
    CREATE INDEX IF NOT EXISTS idx_ld203_report_filing ON us_ld203_report(filing);`);
  // each gift now says where it was read (the House's file or LDA.gov), which report it is in and whether that report is the one that counts
  for (const col of ["src TEXT DEFAULT 'house'", "filing TEXT", "posted TEXT", "amended INTEGER DEFAULT 0", "link TEXT", "counted INTEGER DEFAULT 1", "fetched TEXT"]) { try { db.exec(`ALTER TABLE us_ld203 ADD COLUMN ${col}`); } catch { /* already there */ } }
  db.exec("CREATE INDEX IF NOT EXISTS idx_ld203_filing ON us_ld203(filing)");
  const fail = (res, code, message) => res.status(code).json({ error: { message } }), qstr = (v) => (typeof v === "string" ? v.trim() : "");
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const get = (k, d) => { try { const v = JSON.parse(settingGet(k) || "null"); return v ?? d; } catch { return d; } }, put = (k, v) => settingSet(k, JSON.stringify(v));
  const run = { running: false, what: "", errors: [], did: {}, startedAt: null };
  // Gifts read before a report was known by who filed it cannot be matched to LDA.gov's copy: the House's files are read again, once.
  if (Number(get("ld203V", 0)) < 2) { db.exec("DELETE FROM us_ld203"); db.exec("DELETE FROM us_ld203_report"); put("ld203Files", {}); put("ld203V", 2); }
  const gap = () => (gapMs > 0 ? sleep(gapMs) : null);
  async function page(url, { binary = false, missing = false } = {}) {
    const r = await fetcher(url, { headers: { "user-agent": UA }, redirect: "manual", signal: AbortSignal.timeout(90_000) });
    if (missing && (r.status === 404 || (r.status >= 300 && r.status < 400))) return null; // the Senate sends a missing vote elsewhere
    if (!r.ok) throw new Error(`${new URL(url).host} → HTTP ${r.status}`);
    return binary ? Buffer.from(await r.arrayBuffer()) : r.text();
  }
  // which years' votes are kept: both years of the Congress now sitting, or further back if a first year is set
  const years = () => { const y = new Date(now()).getFullYear(), first = Math.min(y, firstYear || Number(get("congressFirstYear", 0)) || (y % 2 ? y : y - 1)); return Array.from({ length: y - first + 1 }, (_, n) => String(y - n)); };

  // ---- Tennessee's members: names and ids, from the public congress-legislators list ----
  async function syncMembers() {
    run.what = "Tennessee's members of Congress";
    const list = JSON.parse(await page(MEMBERS_URL)), mine = list.filter((p) => p.terms?.at(-1)?.state === ST);
    if (!mine.length) throw new Error("The list of members held nobody from Tennessee.");
    tx(() => { const up = db.prepare("INSERT OR REPLACE INTO us_member VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"); for (const p of mine) { const t = p.terms.at(-1); up.run(p.id.bioguide, p.id.lis || null, (p.id.fec || []).join(","), p.name.official_full || `${p.name.first} ${p.name.last}`, p.name.last, [p.name.first, p.name.nickname, p.name.middle].filter(Boolean).join(","), t.type === "sen" ? "S" : "H", t.district != null ? String(t.district) : "", t.party || "", now()); } });
    put("membersAt", now());
    return { members: mine.length };
  }
  // ---- votes ----
  const putVote = db.prepare("INSERT OR REPLACE INTO us_vote VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), putCast = db.prepare("INSERT OR REPLACE INTO us_vote_cast VALUES (?, ?, ?, ?, ?, ?, ?)");
  function store(chamber, v, url) {
    if (!v || !v.number || !v.year) return false;
    tx(() => { putVote.run(chamber, v.year, v.number, v.congress, v.session, v.date, v.question, v.bill, v.title, v.result, v.yeas, v.nays, v.present, v.absent, url); for (const c of v.votes) if (c.state === ST && c.id) putCast.run(chamber, v.year, v.number, c.id, c.name, c.party, c.vote); });
    return true;
  }
  const haveNumbers = (chamber, year) => new Set(db.prepare("SELECT number FROM us_vote WHERE chamber = ? AND year = ?").all(chamber, year).map((r) => r.number));
  async function syncHouse(year, budget) {
    run.what = `House votes, ${year}`;
    const top = parseHouseIndex(await page(`${HOUSE}/evslegacy/${year}/index.asp`)), have = haveNumbers("H", year); await gap();
    let got = 0;
    for (let n = top; n >= 1 && got < budget; n--) {
      if (have.has(n)) continue;
      const url = `${HOUSE}/evs/${year}/roll${String(n).padStart(3, "0")}.xml`;
      run.what = `House votes, ${year}: roll ${n} of ${top}`;
      if (store("H", parseHouseVote(await page(url)), url)) got++;
      await gap();
    }
    return { got, top, left: Math.max(0, top - have.size - got) };
  }
  async function syncSenate(year, budget) {
    const { congress, session } = congressOf(year);
    run.what = `Senate votes, ${year}`;
    const menu = await page(`${SENATE}/legislative/LIS/roll_call_lists/vote_menu_${congress}_${session}.xml`, { missing: true }); await gap();
    if (!menu) return { got: 0, top: 0, left: 0 };
    const list = parseSenateMenu(menu).votes.map((v) => v.number).sort((a, b) => b - a), have = haveNumbers("S", year);
    let got = 0;
    for (const n of list) {
      if (got >= budget) break;
      if (have.has(n)) continue;
      const url = `${SENATE}/legislative/LIS/roll_call_votes/vote${congress}${session}/vote_${congress}_${session}_${String(n).padStart(5, "0")}.xml`;
      run.what = `Senate votes, ${year}: vote ${n} of ${list[0] || 0}`;
      const xml = await page(url, { missing: true });
      if (xml && store("S", { ...parseSenateVote(xml), year: String(year) }, url)) got++;
      await gap();
    }
    return { got, top: list.length, left: Math.max(0, list.length - have.size - got) };
  }
  // ---- the House's list of financial disclosure reports ----
  async function syncDisclosures() {
    const y = new Date(now()).getFullYear(), members = new Set(db.prepare("SELECT UPPER(last) l FROM us_member WHERE chamber = 'H'").all().map((r) => r.l));
    let n = 0;
    for (const year of [y, y - 1, y - 2]) {
      run.what = `House financial disclosure reports, ${year}`;
      const zip = await page(`${HOUSE_FD}/public_disc/financial-pdfs/${year}FD.zip`, { binary: true, missing: true }); await gap();
      if (!zip) continue;
      const files = entries(zip), name = [...files.keys()].find((k) => /\.txt$/i.test(k));
      if (!name) continue;
      const rows = parseFdIndex(read(zip, files.get(name))).filter((r) => r.seat.startsWith(ST));
      tx(() => { const up = db.prepare("INSERT OR REPLACE INTO us_disclosure VALUES ('H', ?, ?, ?, ?, ?, ?, ?, ?, ?)"); for (const r of rows) { up.run(r.year || String(year), r.doc, r.type, [r.prefix, r.first, r.last, r.suffix].filter(Boolean).join(" "), r.last, r.seat, /^Hon/i.test(r.prefix) || members.has(r.last.toUpperCase()) ? 1 : 0, r.filed, fdUrl({ ...r, year: r.year || String(year) })); n++; } });
    }
    put("disclosuresAt", now());
    return { reports: n };
  }
  // ---- LD-203: lobbyists' reported gifts, kept where they benefit Tennessee ----
  function matcher() {
    // people: sitting members only. A candidate who is not a member counts through their committee, never by name alone.
    const people = db.prepare("SELECT bioguide id, name, last, firsts FROM us_member").all().map((m) => ({ id: m.id, name: m.name, last: m.last, firsts: String(m.firsts || "").split(",") })), committees = new Map();
    if (has("fec_committee")) for (const c of db.prepare("SELECT cmte_id id, name FROM fec_committee WHERE name IS NOT NULL AND (state = ? OR cand_id IN (SELECT cand_id FROM fec_candidate WHERE state = ?))").all(ST, ST)) { const k = orgKey(c.name); if (k && !committees.has(k)) committees.set(k, { id: c.id, name: tidy(c.name) }); }
    return tennesseeMatcher(people, committees, ST);
  }
  async function syncLd203({ files = 1 } = {}) {
    const y = new Date(now()).getFullYear(), done = get("ld203Files", {}), half = new Date(now()).getMonth() < 6 ? "MidYear" : "YearEnd";
    // newest first: this half-year's file is read again each week (reports keep arriving), an older one once
    const wanted = [];
    for (let year = y; year >= y - 3; year--) for (const h of ["YearEnd", "MidYear"]) { if (year === y && h === "YearEnd" && half === "MidYear") continue; wanted.push({ file: `${year}_${h}_XML.zip`, year: String(year), live: year === y || (year === y - 1 && h === "YearEnd" && half === "MidYear") }); }
    const due = wanted.filter((w) => !done[w.file] || (w.live && now() - done[w.file] > 7 * 86_400_000)).slice(0, files);
    let kept = 0, read203 = 0;
    for (const w of due) {
      run.what = `lobbyists' gift reports, ${w.file.replace(/_XML\.zip$/, "").replace("_", " ")}`;
      const zip = await page(`${LC}/${w.file}`, { binary: true, missing: true }); await gap();
      if (!zip) { done[w.file] = now(); put("ld203Files", done); continue; } // not published yet
      const match = matcher(), list = entries(zip), rows = [], reports = [], today = new Date(now()).toISOString().slice(0, 10);
      for (const [name, e] of list) {
        if (!/\.xml$/i.test(name)) continue;
        const r = parseLd203(read(zip, e));
        if (!r) continue;
        read203++;
        const doc = name.replace(/^.*\//, "").replace(/\.xml$/i, ""), full = { ...r, year: r.year || w.year }, key = filingKey(full);
        reports.push(["house", doc, key, r.signed || "", r.amended ? 1 : 0, w.file]);
        for (const i of r.items) { const t = match(i); if (t) rows.push([w.file, doc, full.year, r.period, r.filer, tidy(r.registrant), tidy(r.lobbyist), tidy(i.contributor), tidy(i.payee), tidy(i.honoree), i.amount, i.date, i.kind, t.id, t.name, t.how, "house", key, r.signed || "", r.amended ? 1 : 0, "", today]); }
      }
      tx(() => {
        db.prepare("DELETE FROM us_ld203 WHERE file = ?").run(w.file); db.prepare("DELETE FROM us_ld203_report WHERE src = 'house' AND file = ?").run(w.file);
        for (const r of rows) putGift.run(...r);
        for (const r of reports) putReport.run(...r);
        settleNow(); // in the same step, so no gift is ever counted twice in between
      });
      kept += rows.length; done[w.file] = now(); put("ld203Files", done);
    }
    return { files: due.length, reports: read203, kept, left: wanted.filter((w) => !done[w.file]).length };
  }
  const putGift = db.prepare("INSERT INTO us_ld203 (file, doc, year, period, filer, registrant, lobbyist, contributor, payee, honoree, amount, date, kind, tn, tn_name, how, src, filing, posted, amended, link, fetched) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const putReport = db.prepare("INSERT OR REPLACE INTO us_ld203_report (src, doc, filing, posted, amended, file) VALUES (?, ?, ?, ?, ?, ?)");
  // One report can be on file more than once: read from the House's file and from LDA.gov, or filed and then amended.
  // Only its standing version is counted; the gifts of every other version are kept, marked as not counted.
  // `only`: the reports just touched; without it, every report that has a gift on file. Runs inside the caller's step.
  function settleNow(only = null) {
    const versions = db.prepare("SELECT src, doc, posted, amended FROM us_ld203_report WHERE filing = ?"), mark = db.prepare("UPDATE us_ld203 SET counted = CASE WHEN src = ? AND doc = ? THEN 1 ELSE 0 END WHERE filing = ?");
    let groups = 0;
    for (const filing of only || db.prepare("SELECT DISTINCT filing FROM us_ld203 WHERE filing IS NOT NULL").all().map((r) => r.filing)) { const top = standing(versions.all(filing)); if (!top) continue; groups++; mark.run(top.src, top.doc, filing); }
    return { groups };
  }
  const settle = () => tx(() => settleNow());

  // ---- the same reports from LDA.gov's API ----
  // Asked for a few at a time and well inside its limit for visitors without a key (15 requests a minute): by the last
  // name of each Tennessee member (as the person named, and in the name of the committee paid), and by the name of each
  // committee of a Tennessee candidate for Congress. Every report that comes back is noted; its gifts are kept by the
  // same test as the House's file. No key and no account are used.
  function ldaWanted() {
    const y = new Date(now()).getFullYear(), month = new Date(now()).getMonth(), members = db.prepare("SELECT last FROM us_member WHERE last IS NOT NULL AND last != ''").all().map((m) => m.last), lasts = members.map((l) => l.toUpperCase());
    const names = has("fec_committee") && has("fec_candidate") ? db.prepare("SELECT DISTINCT c.name FROM fec_committee c JOIN fec_candidate k ON k.cand_id = c.cand_id WHERE k.state = ? AND c.name IS NOT NULL AND CAST(COALESCE(c.last_cycle, 0) AS INTEGER) >= ? ORDER BY c.name").all(ST, y + (y % 2) - 2).map((c) => tidy(c.name)).filter((n) => n && n.length >= 6 && !lasts.some((l) => n.toUpperCase().includes(l))) : [];
    const out = [];
    for (let year = y; year >= y - 3; year--) {
      const live = year === y || (year === y - 1 && month < 6); // reports for this year, and last year's until the summer, are still arriving
      for (const last of members) { out.push({ key: `${year}|honoree|${last}`, year, by: "honoree", q: last, live }); out.push({ key: `${year}|payee|${last}`, year, by: "payee", q: last, live }); }
      for (const n of names) out.push({ key: `${year}|payee|${n}`, year, by: "payee", q: n, live });
    }
    return out;
  }
  async function syncLda({ requests = 30 } = {}) {
    const wait = Number(get("ldaWaitUntil", 0)) || 0;
    if (now() < wait) return { waiting: Math.ceil((wait - now()) / 1000) };
    const done = get("ldaDone", {}), wanted = ldaWanted(), due = wanted.filter((w) => !done[w.key] || (w.live && now() - done[w.key] > WEEK)), match = matcher(), today = new Date(now()).toISOString().slice(0, 10);
    let asked = 0, reports = 0, kept = 0, next = get("ldaNext", null);
    for (const w of due) {
      if (asked >= requests) break;
      let url = next && next.key === w.key && /^https:\/\/lda\.gov\/api\/v1\/contributions\//.test(next.url) ? next.url : `${LDA}/contributions/?${new URLSearchParams({ filing_year: String(w.year), [`contribution_${w.by}`]: w.q, page_size: "25" })}`;
      while (url && asked < requests) {
        run.what = `LDA.gov: reports for ${w.year} naming ${w.q}`;
        if (asked) await sleep(ldaGapMs);
        const r = await fetcher(url, { headers: { "user-agent": LDA_UA, accept: "application/json" }, signal: AbortSignal.timeout(90_000) });
        asked++;
        if (r.status === 429) { const secs = Number(String((await r.json().catch(() => ({})))?.detail || "").match(/(\d+)\s*seconds/)?.[1]) || 900; put("ldaWaitUntil", now() + secs * 1000); put("ldaNext", url ? { key: w.key, url } : null); return { asked, reports, kept, waiting: secs }; }
        if (r.status === 401 || r.status === 403) throw new Error("LDA.gov now asks for a key or an account. Nothing more is asked of it until you decide.");
        if (!r.ok) throw new Error(`lda.gov → HTTP ${r.status}`);
        const page = await r.json(), list = Array.isArray(page?.results) ? page.results : [];
        tx(() => {
          const touched = new Set();
          for (const raw of list) {
            const f = parseLdaReport(raw);
            if (!f.uuid || !f.year) continue;
            const key = filingKey(f);
            touched.add(key);
            reports++;
            putReport.run("lda", f.uuid, key, f.signed || "", f.amended ? 1 : 0, "lda.gov");
            db.prepare("DELETE FROM us_ld203 WHERE src = 'lda' AND doc = ?").run(f.uuid);
            for (const i of f.items) { const t = match(i); if (t) { putGift.run("lda.gov", f.uuid, f.year, f.period, f.filer, tidy(f.registrant), tidy(f.lobbyist), tidy(i.contributor), tidy(i.payee), tidy(i.honoree), i.amount, i.date, i.kind, t.id, t.name, t.how, "lda", key, f.signed || "", f.amended ? 1 : 0, f.link, today); kept++; } }
          }
          settleNow(touched); // each page is settled as it arrives: a gift is never counted twice, even for a moment
        });
        url = typeof page?.next === "string" && /^https:\/\/lda\.gov\/api\/v1\/contributions\//.test(page.next) ? page.next : null;
        next = url ? { key: w.key, url } : null; put("ldaNext", next);
      }
      if (!url) { done[w.key] = now(); put("ldaDone", done); }
    }
    put("ldaAt", now());
    return { asked, reports, kept, left: wanted.filter((w) => !done[w.key]).length };
  }

  const wantedNever = () => { const done = get("ld203Files", {}), y = new Date(now()).getFullYear(); let n = 0; for (let year = y; year >= y - 3; year--) for (const h of ["YearEnd", "MidYear"]) if (!done[`${year}_${h}_XML.zip`]) n++; return n; };
  // ---- one run ----
  const WEEK = 7 * 86_400_000, dueAt = (k, every = WEEK) => now() - Number(get(k, 0) || 0) > every;
  async function runAll({ votes = 140, files = 1, force = false, lda = 30 } = {}) {
    if (run.running) return { running: true };
    Object.assign(run, { running: true, startedAt: now(), errors: [], did: {}, what: "" });
    const part = async (name, fn) => { try { run.did[name] = await fn(); } catch (e) { run.errors.push(`${name}: ${e.message}`.slice(0, 200)); } };
    try {
      if (force || dueAt("membersAt") || !db.prepare("SELECT 1 FROM us_member LIMIT 1").get()) await part("members", syncMembers);
      if (force || dueAt("disclosuresAt")) await part("disclosures", syncDisclosures);
      let left = votes;
      for (const y of years()) { for (const [name, fn] of [[`House ${y}`, syncHouse], [`Senate ${y}`, syncSenate]]) { if (left <= 0) break; await part(name, async () => { const r = await fn(y, Math.ceil(left / 2)); left -= r.got; return r; }); } }
      // after the upgrade that told reports apart, the House's files are read again a few at a time
      await part("lobbyists", () => syncLd203({ files: Math.max(files, wantedNever() > 2 ? 3 : 1) }));
      if (settingGet("ldaAuto") !== "off" && db.prepare("SELECT 1 FROM us_member LIMIT 1").get()) await part("LDA.gov", () => syncLda({ requests: lda }));
    } finally { Object.assign(run, { running: false, what: "" }); put("congressRunAt", now()); }
    return { ...run.did, errors: run.errors.slice(0, 6) };
  }
  function status() {
    const v = db.prepare("SELECT chamber, year, COUNT(*) n, MAX(date) last FROM us_vote GROUP BY chamber, year ORDER BY year DESC, chamber").all();
    return { running: run.running, what: run.what, errors: run.errors.slice(0, 6), lastRunAt: Number(get("congressRunAt", 0)) || null, years: years(), members: db.prepare("SELECT COUNT(*) n FROM us_member").get().n, votes: v, disclosures: db.prepare("SELECT COUNT(*) n FROM us_disclosure").get().n,
      ld203: { rows: db.prepare("SELECT COUNT(*) n FROM us_ld203 WHERE COALESCE(counted, 1) = 1").get().n, files: Object.keys(get("ld203Files", {})).length, notCounted: db.prepare("SELECT COUNT(*) n FROM us_ld203 WHERE counted = 0").get().n }, lda: ldaStatus(), did: run.did, on: settingGet("congressAuto") !== "off" };
  }

  function ldaStatus() {
    const wanted = ldaWanted(), done = get("ldaDone", {}), wait = Number(get("ldaWaitUntil", 0)) || 0, n = db.prepare("SELECT COUNT(*) n, SUM(COALESCE(counted, 1) = 1) counted, MAX(fetched) retrieved FROM us_ld203 WHERE src = 'lda'").get();
    return { on: settingGet("ldaAuto") !== "off", searches: wanted.length, searched: wanted.filter((w) => done[w.key]).length, reports: db.prepare("SELECT COUNT(*) n FROM us_ld203_report WHERE src = 'lda'").get().n, gifts: n.n || 0, counted: n.counted || 0, retrieved: n.retrieved || "", lastAt: Number(get("ldaAt", 0)) || null, waitingUntil: wait > now() ? wait : null, cite: LDA_CITE, key: false };
  }
  // ---- pages ----
  const cycleYears = (req) => { const c = qstr(req.query.cycle); return /^(19|20)\d\d$/.test(c) && Number(c) % 2 === 0 ? [String(Number(c) - 1), c] : null; };
  const words = (q) => qstr(q).toUpperCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 5);
  const members = () => db.prepare("SELECT bioguide, lis, fec, name, last, chamber, district, party FROM us_member ORDER BY chamber DESC, CAST(district AS INTEGER), last").all().map((m) => ({ ...m, key: m.chamber === "S" ? m.lis : m.bioguide, fec: String(m.fec || "").split(",").filter(Boolean) }));
  app.get("/api/congress/tn", (_req, res) => res.json({ members: members(), status: status(), senateDisclosures: SENATE_EFD }));
  // roll calls with how Tennessee's members voted; split=1 keeps the ones where they did not all vote the same way
  app.get("/api/congress/votes", (req, res) => {
    const chamber = ["H", "S"].includes(qstr(req.query.chamber)) ? qstr(req.query.chamber) : "", year = /^\d{4}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : "", cy = cycleYears(req), member = qstr(req.query.member), w = words(req.query.q), where = ["1 = 1"], args = [];
    if (chamber) { where.push("v.chamber = ?"); args.push(chamber); }
    if (year) { where.push("v.year = ?"); args.push(year); } else if (cy) { where.push("v.year IN (?, ?)"); args.push(...cy); }
    for (const x of w) { where.push("UPPER(v.question || ' ' || COALESCE(v.bill, '') || ' ' || COALESCE(v.title, '')) LIKE ?"); args.push(`%${x}%`); }
    if (member) { where.push("EXISTS (SELECT 1 FROM us_vote_cast c WHERE c.chamber = v.chamber AND c.year = v.year AND c.number = v.number AND c.member = ?)"); args.push(member); }
    if (req.query.split === "1") where.push("(SELECT COUNT(DISTINCT CASE WHEN c.vote IN ('Yea', 'Aye') THEN 'Y' WHEN c.vote IN ('Nay', 'No') THEN 'N' END) FROM us_vote_cast c WHERE c.chamber = v.chamber AND c.year = v.year AND c.number = v.number) > 1");
    const ws = where.join(" AND "), at = Math.max(0, Number(req.query.offset) || 0), rows = db.prepare(`SELECT v.* FROM us_vote v WHERE ${ws} ORDER BY v.date DESC, v.number DESC LIMIT 100 OFFSET ?`).all(...args, at);
    const cast = db.prepare("SELECT member, name, party, vote FROM us_vote_cast WHERE chamber = ? AND year = ? AND number = ? ORDER BY name");
    res.json({ rows: rows.map((v) => ({ chamber: v.chamber, year: v.year, number: v.number, date: v.date, question: v.question, bill: v.bill, title: v.title, result: v.result, yeas: v.yeas, nays: v.nays, url: v.url, cast: cast.all(v.chamber, v.year, v.number) })), total: db.prepare(`SELECT COUNT(*) n FROM us_vote v WHERE ${ws}`).get(...args).n, offset: at, members: members(), years: db.prepare("SELECT DISTINCT year FROM us_vote ORDER BY year DESC").all().map((r) => r.year), status: status() });
  });
  app.get("/api/congress/disclosures", (req, res) => {
    const year = /^\d{4}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : "", cy = cycleYears(req), w = words(req.query.q), where = ["1 = 1"], args = [];
    if (year) { where.push("year = ?"); args.push(year); } else if (cy) { where.push("year IN (?, ?)"); args.push(...cy); }
    if (req.query.members === "1") where.push("member = 1");
    if (req.query.kind) { where.push("kind = ?"); args.push(qstr(req.query.kind)); }
    for (const x of w) { where.push("UPPER(name || ' ' || seat) LIKE ?"); args.push(`%${x}%`); }
    const rows = db.prepare(`SELECT * FROM us_disclosure WHERE ${where.join(" AND ")} ORDER BY filed DESC, name LIMIT 1000`).all(...args);
    res.json({ rows: rows.map((r) => ({ chamber: r.chamber, year: r.year, doc: r.doc, kind: r.kind, what: fdKind(r.kind), name: r.name, seat: r.seat, member: !!r.member, filed: r.filed, url: r.url })), years: db.prepare("SELECT year, COUNT(*) n FROM us_disclosure GROUP BY year ORDER BY year DESC").all(), kinds: db.prepare("SELECT kind, COUNT(*) n FROM us_disclosure GROUP BY kind ORDER BY n DESC").all().map((k) => ({ ...k, what: fdKind(k.kind) })),
      senate: { gathered: false, url: SENATE_EFD, why: "The Senate’s reports open only after a visitor ticks an agreement about how they may be used, so the app does not gather them. Open the Senate’s site to search them yourself." }, status: status() });
  });
  // lobbyists' reported gifts to Tennessee members, candidates and committees; `to` keeps one of them (a bioguide, candidate or committee id)
  function ld203({ to = [], q = "", year = "", cy = null, min = 0, limit = 500 } = {}) {
    const where = ["COALESCE(counted, 1) = 1"], args = [];
    if (to.length) { where.push(`tn IN (${to.map(() => "?").join(",")})`); args.push(...to); }
    if (year) { where.push("year = ?"); args.push(year); } else if (cy) { where.push("year IN (?, ?)"); args.push(...cy); }
    for (const x of words(q)) { where.push("UPPER(registrant || ' ' || lobbyist || ' ' || payee || ' ' || honoree || ' ' || tn_name) LIKE ?"); args.push(`%${x}%`); }
    if (min) { where.push("amount >= ?"); args.push(min); }
    const ws = where.join(" AND "), t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount), 0) total, COUNT(DISTINCT COALESCE(NULLIF(lobbyist, ''), registrant)) givers FROM us_ld203 WHERE ${ws}`).get(...args);
    return { rows: db.prepare(`SELECT * FROM us_ld203 WHERE ${ws} ORDER BY date DESC, amount DESC LIMIT ?`).all(...args, limit).map((r) => ({ id: r.id, year: r.year, period: r.period, filer: r.filer, registrant: r.registrant, lobbyist: r.lobbyist, contributor: r.contributor, payee: r.payee, honoree: r.honoree, amount: r.amount, date: r.date, kind: r.kind, to: r.tn, toName: r.tn_name, how: r.how, source: r.src === "lda" ? "LDA.gov" : "Clerk of the House", link: r.src === "lda" ? r.link || "" : "", retrieved: r.fetched || "", amended: !!r.amended })), total: t.n, amount: round(t.total), givers: t.givers,
      byGiver: db.prepare(`SELECT COALESCE(NULLIF(lobbyist, ''), registrant) name, MAX(registrant) registrant, COUNT(*) n, SUM(amount) total FROM us_ld203 WHERE ${ws} GROUP BY 1 ORDER BY total DESC LIMIT 40`).all(...args).map((g) => ({ ...g, total: round(g.total) })),
      byRecipient: db.prepare(`SELECT tn id, MAX(tn_name) name, COUNT(*) n, SUM(amount) total FROM us_ld203 WHERE ${ws} GROUP BY tn ORDER BY total DESC LIMIT 40`).all(...args).map((g) => ({ ...g, total: round(g.total) })) };
  }
  app.get("/api/congress/ld203", (req, res) => {
    const asked = qstr(req.query.to).split(",").map((x) => x.trim()).filter((x) => /^[A-Z0-9]{6,12}$/.test(x)).slice(0, 30), to = [...asked];
    // a member's own id and their FEC candidate ids are the same person: asking for one finds what was filed under the other
    for (const m of db.prepare("SELECT bioguide, fec FROM us_member").all()) { const ids = [m.bioguide, ...String(m.fec || "").split(",").filter(Boolean)]; if (ids.some((x) => asked.includes(x))) to.push(...ids.filter((x) => !to.includes(x))); }
    const year = /^\d{4}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : "";
    res.json({ ...ld203({ to, q: qstr(req.query.q), year, cy: cycleYears(req), min: Math.max(0, Number(req.query.min) || 0) }), years: db.prepare("SELECT year, COUNT(*) n FROM us_ld203 WHERE COALESCE(counted, 1) = 1 GROUP BY year ORDER BY year DESC").all(), status: status(), ...citation() });
  });
  // What is said beside these gifts wherever they are shown: how they are kept, where they were read, and LDA.gov's own sentence.
  function citation() {
    const l = ldaStatus(), day = l.retrieved ? new Date(`${l.retrieved}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : "";
    return { note: "Lobbyists and their firms report these gifts themselves on form LD-203, in their own words. A gift is kept here when the committee paid is a Tennessee committee on file, or the person named is a Tennessee member or candidate by first and last name. The reports are read from two places, the Clerk of the House’s files and LDA.gov; a report found in both, or filed and later amended, is counted once, in its newest version.",
      cite: `${l.gifts ? `Data from LDA.gov were retrieved through its API on ${day}. ` : ""}${LDA_CITE}`, citeLda: LDA_CITE, retrieved: l.retrieved };
  }
  app.get("/api/congress/status", (_req, res) => res.json(status()));
  app.post("/api/congress/lda", (req, res) => { settingSet("ldaAuto", req.body?.on === false ? "off" : "on"); res.json(status()); });
  app.post("/api/congress/sync", (req, res) => { if (run.running) return res.json({ running: true }); runAll({ votes: 300, files: 2, force: req.body?.all === true }).catch((e) => console.warn("[congress]", e.message)); res.json({ started: true }); });
  app.post("/api/congress/auto", (req, res) => { settingSet("congressAuto", req.body?.on === false ? "off" : "on"); res.json(status()); });

  const tick = () => { if (settingGet("congressAuto") === "off" || run.running) return; runAll().then((r) => { const did = Object.entries(r).filter(([k, v]) => k !== "errors" && v && (v.got || v.kept || v.members || v.reports)).map(([k, v]) => `${k} ${v.got ?? v.kept ?? v.members ?? v.reports}`); if (did.length || r.errors?.length) console.log(`[congress] ${did.join(", ") || "nothing new"}${r.errors?.length ? `; not answered: ${r.errors.join("; ")}` : ""}`); }).catch((e) => console.warn("[congress]", e.message)); };
  if (background) { setTimeout(tick, Number(process.env.CONGRESS_CHECK_MS || 540_000)).unref(); setInterval(tick, 30 * 60_000).unref(); }
  return { runAll, status, syncMembers, syncHouse, syncSenate, syncDisclosures, syncLd203, syncLda, settle, ld203, members, citation };
}
