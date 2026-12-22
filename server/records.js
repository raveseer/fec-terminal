// Records requests: one line for each of Tennessee's 95 counties, to keep track of asking its election commission
// for the campaign finance reports it holds on paper.
//
// A county whose reports the app already gets from an online portal needs no request. For every other county the
// reader chooses: write the request, or leave the county alone. Writing it fills in a letter to read, copy or open
// in a mail program. The app sends nothing: it has no way to. What was decided, when a request went out and what
// came back are kept in the database here, with the reader's own name for the letter; none of it is in the code.
//
// Who to write to comes from the reader's own spreadsheet or list when one has been loaded, otherwise from the
// Secretary of State's public list of county election commissions, whose addresses are marked as not confirmed.
// A loaded list may say, county by county, how far its address was checked (CHECKS below); that mark is kept.
import { xlsxRows } from "./xlsx.js";

export const COMMISSIONS_URL = "https://tnsos.org/elections/election_commissions.php?Show=All";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const strip = (s) => String(s || "").replace(/<br\s*\/?>/gi, ", ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").replace(/\s+,/g, ",").replace(/(,\s*)+$/, "").trim();
export const SUBJECT = "Records request: campaign financial disclosure reports, 2022 to present";
// the letter, with [NAME], [COUNTY] and [MY NAME] to fill in
export const LETTER = `Hi [NAME],

Under the Tennessee Public Records Act, I'm requesting copies of the campaign financial disclosure reports filed with the [COUNTY] County Election Commission from January 1, 2022 to the present. That includes every local candidate and committee, plus any amended or late contribution reports.

PDFs by email or a download link would be great. If the reports are already online, or you can export them from a system, just point me there.

If there's a charge, please send me an estimate first so I can approve it before you start. If you need your own form, proof of residency or anything else from me, tell me what and I'll send it.

Thanks for your help,
[MY NAME]`;
export const STATUSES = ["", "sent", "answered", "received"]; // "" = not sent
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/;

// the name to greet: a first name when the contact is a person ("Dana Rivers" → "Dana"), else a plain greeting
export function greetingName(name) {
  const words = String(name || "").replace(/\b(Mr|Mrs|Ms|Dr|Hon)\.?\s+/gi, "").trim().split(/\s+/).filter(Boolean);
  return words.length >= 2 && /^[A-Z][a-zA-Z'’-]+$/.test(words[0]) && !/^(County|Election|Administrator|Office|Commission|The)$/i.test(words[0]) ? words[0] : "there";
}
// the letter for one county: { to, subject, body, mailto, missing: [...] }
export function letterFor({ county, contact = {}, myName = "" }) {
  const missing = [...(myName.trim() ? [] : ["your name"]), ...(EMAIL.test(contact.email || "") ? [] : ["an email address for this county"])];
  const body = LETTER.replaceAll("[NAME]", greetingName(contact.name)).replaceAll("[COUNTY]", county).replaceAll("[MY NAME]", myName.trim() || "[MY NAME]"), to = EMAIL.test(contact.email || "") ? contact.email : "";
  return { to, subject: SUBJECT, body, mailto: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(SUBJECT)}&body=${encodeURIComponent(body)}`, missing };
}
// the Secretary of State's list: one block per county with its administrator, address, phone and email
export function parseCommissions(html) {
  const out = [];
  for (const block of String(html || "").split(/<div class="title">/i).slice(1)) {
    const county = strip(block.split(/<\/div>/i)[0]), field = (label) => { const m = block.match(new RegExp(`<strong>\\s*${label}[^<]*</strong>\\s*</td>\\s*<td[^>]*>([\\s\\S]*?)</td>`, "i")); return m ? strip(m[1]) : ""; };
    const email = (block.match(/<strong>\s*Email:[\s\S]*?mailto:([^'"\s>]+)/i) || [])[1] || "";
    if (county) out.push({ county, name: field("Administrator"), address: field("Address"), phone: field("Phone"), email: EMAIL.test(email) ? email : "", website: (block.match(/<strong>\s*Web ?site[\s\S]*?href=['"]([^'"]+)['"]/i) || [])[1] || "" });
  }
  return out;
}
// A spreadsheet of contacts: the first row names the columns, in any order. County is required; name, title, email,
// phone and notes are taken when a column's heading says so. Cells are data and nothing else.
export function parseContactSheet(rows) {
  const head = (rows[0] || []).map((h) => String(h || "").trim().toLowerCase()), col = (...names) => head.findIndex((h) => names.some((n) => h === n || h.includes(n)));
  const at = { county: col("county"), name: col("contact name", "name", "contact", "administrator", "custodian"), email: col("email", "e-mail"), phone: col("phone"), title: col("title", "role", "position"), notes: col("note", "comment") };
  if (at.county < 0) throw new Error("The sheet needs a column headed County.");
  const text = (r, i) => (i >= 0 ? String(r[i] ?? "").replace(/\s+/g, " ").trim().slice(0, 200) : "");
  return rows.slice(1).map((r) => ({ county: text(r, at.county).replace(/\s+county$/i, ""), name: text(r, at.name), email: EMAIL.test(text(r, at.email)) ? text(r, at.email) : "", phone: text(r, at.phone), title: text(r, at.title), notes: text(r, at.notes) })).filter((c) => c.county);
}

// How far an address was checked, as a loaded list marks it. Only Y counts as confirmed.
export const CHECKS = { Y: "seen on the county's own page", N: "on the state's list but not on the county's page: call first", U: "the county's page was not checked", D: "the county's page shows something different: call first" };
// A plain list of contacts, one county to a line: county | administrator | email | check | phone. A remark in
// brackets after the county, or after a comma in the name, is kept as a note; a name the list calls unclear is left
// blank and the remark kept. Lines that do not fit are skipped. Every cell is text and nothing else.
export function parseContactLines(text) {
  const out = [], clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  for (const line of String(text || "").split(/\r?\n/)) {
    const cells = line.split("|").map(clean);
    if (cells.length < 3 || !cells[0] || /^(administrator|name|contact|contact name)$/i.test(cells[1])) continue; // too short, or the line that names the columns
    const notes = [], head = cells[0].match(/^([^(]+?)\s*\(([^)]*)\)\s*$/), county = (head ? head[1] : cells[0]).replace(/\s+county$/i, "");
    if (head) notes.push(head[2]);
    let name = cells[1] || "";
    if (/^unclear\b/i.test(name)) { notes.push(name); name = ""; }
    else { const cut = name.search(/\s*[,(]/); if (cut > 0) { notes.push(name.slice(cut).replace(/^[\s,]+/, "")); name = name.slice(0, cut); } }
    const check = /^[YNUD]$/i.test(cells[3] || "") ? cells[3].toUpperCase() : "";
    out.push({ county, name, email: EMAIL.test(cells[2] || "") ? cells[2] : "", check, phone: cells[4] || "", notes: notes.filter(Boolean).join("; ") });
  }
  return out;
}

// `sites`: counties whose reports come from the county's own web site, not the vendor portal: [{ sub, county, url }]
export function registerRecords(app, { db, settingGet, settingSet, counties = {}, express = null, fetcher = fetch, now = Date.now, sites = [] }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tn_records_request (county TEXT PRIMARY KEY, decision TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', sent_at TEXT, answered_at TEXT, received_at TEXT, notes TEXT, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tn_county_contact (county TEXT PRIMARY KEY, name TEXT, email TEXT, phone TEXT, address TEXT, website TEXT, title TEXT, source TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL);`);
  for (const col of ["seen TEXT", "note TEXT"]) { try { db.exec(`ALTER TABLE tn_county_contact ADD COLUMN ${col}`); } catch { /* already there */ } }
  const fail = (res, code, message) => res.status(code).json({ error: { message } }), qstr = (v) => (typeof v === "string" ? v.trim() : "");
  const COUNTIES = [...new Set(Object.values(counties))].sort(), byLower = new Map(COUNTIES.map((c) => [c.toLowerCase().replace(/[^a-z]/g, ""), c])), countyOf = (name) => byLower.get(String(name || "").toLowerCase().replace(/\s+county$/, "").replace(/[^a-z]/g, "")) || null;
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const today = () => new Date(now()).toISOString().slice(0, 10);

  // What the app already has for each county. A county has an online source on file (the vendor portal, or the
  // county's own site) or it does not; the app "already gets its reports" only when that source is in use: something
  // on it is dated this year or last. A source that holds nothing, or that stopped being used years ago, leaves the
  // county needing a request like any other.
  let hand = { at: 0 };
  function onHand() {
    if (now() - hand.at < 60_000 && hand.portal) return hand;
    const portal = new Map(), uploaded = new Map(), year = new Date(now()).getFullYear(), DAY = /^\d{4}-\d\d-\d\d$/, own = new Map(sites.map((x) => [x.sub, x]));
    if (has("local_source")) for (const s of db.prepare("SELECT sub, county, customer_id FROM local_source").all()) {
      const c = countyOf(s.county), site = own.get(s.sub) || null;
      if (!c || (!site && !s.customer_id)) continue;
      // (a report from a county's own site may be known only by its year)
      const docs = has("local_doc") ? db.prepare("SELECT COUNT(*) n, MAX(CASE WHEN length(submitted) > 4 THEN substr(submitted, 1, 10) END) newest, MAX(CASE WHEN length(submitted) = 4 AND submitted GLOB '[12][0-9][0-9][0-9]' THEN submitted END) year FROM local_doc WHERE sub = ? AND kind IN ('cfd', 'interim')").get(s.sub) : { n: 0, newest: null, year: null };
      // some portals give no filing date for a report, so the newest dated row counts as well
      const rows = has("local_item") ? db.prepare("SELECT MAX(date) newest FROM local_item WHERE sub = ? AND date GLOB '20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date <= ?").get(s.sub, today()) : { newest: null }; // a date after today is a slip of the pen
      const day = [docs.newest, rows.newest].filter((d) => DAY.test(d || "") && d <= today()).sort().at(-1) || "", newest = docs.year && Number(docs.year) <= year && docs.year > day.slice(0, 4) ? docs.year : day; // a bare year when nothing dated is as new
      const found = { url: site ? site.url : `https://${s.sub}.easyvotecampaignfinance.com/home/publicfilings`, reports: docs.n || 0, newest, current: !!newest && Number(newest.slice(0, 4)) >= year - 1, site: !!site }, had = portal.get(c);
      if (!had || (found.current && !had.current) || (found.current === had.current && found.newest > had.newest)) portal.set(c, found); // a county with two sources is judged by the one in use
    }
    if (has("local_filer") && has("local_doc")) for (const r of db.prepare("SELECT f.county, COUNT(*) n FROM local_doc d JOIN local_filer f ON f.filer_id = d.filer_id WHERE d.sub = 'uploads' GROUP BY f.county").all()) { const c = countyOf(r.county); if (c) uploaded.set(c, (uploaded.get(c) || 0) + r.n); }
    return (hand = { at: now(), portal, uploaded });
  }
  // contacts from the state's list never replace ones the reader loaded or corrected
  const putRow = db.prepare(`INSERT INTO tn_county_contact (county, name, email, phone, address, website, title, source, confirmed, fetched_at, seen, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(county) DO UPDATE SET name = excluded.name, email = excluded.email, phone = excluded.phone, address = excluded.address, website = excluded.website, title = excluded.title, source = excluded.source, confirmed = excluded.confirmed, fetched_at = excluded.fetched_at, seen = excluded.seen, note = excluded.note`);
  const putContact = { run: (county, name, email, phone, address, website, title, source, confirmed, at, seen = "", note = "") => putRow.run(county, name, email, phone, address, website, title, source, confirmed, at, seen || "", note || "") };
  async function loadStateList() {
    const r = await fetcher(COMMISSIONS_URL, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`The Secretary of State's list → HTTP ${r.status}`);
    const list = parseCommissions(await r.text()).map((c) => ({ ...c, county: countyOf(c.county) })).filter((c) => c.county);
    if (list.length < 80) throw new Error("The Secretary of State's list could not be read.");
    const mine = new Set(db.prepare("SELECT county FROM tn_county_contact WHERE source != 'state list'").all().map((c) => c.county));
    tx(() => { for (const c of list) if (!mine.has(c.county)) putContact.run(c.county, c.name, c.email, c.phone, c.address, c.website, "Administrator of Elections", "state list", 0, now()); });
    settingSet("recordsContactsAt", String(now()));
    return { counties: list.length, kept: mine.size };
  }
  const row = (county) => db.prepare("SELECT * FROM tn_records_request WHERE county = ?").get(county) || { county, decision: "", status: "", sent_at: null, answered_at: null, received_at: null, notes: "" };
  const contactOf = (county) => { const c = db.prepare("SELECT * FROM tn_county_contact WHERE county = ?").get(county); return c ? { name: c.name || "", email: c.email || "", phone: c.phone || "", address: c.address || "", website: c.website || "", title: c.title || "", source: c.source, confirmed: !!c.confirmed, check: CHECKS[c.seen] ? c.seen : "", checked: CHECKS[c.seen] || "", note: c.note || "" } : { name: "", email: "", phone: "", address: "", website: "", title: "", source: "", confirmed: false, check: "", checked: "", note: "" }; };
  function list() {
    const { portal, uploaded } = onHand();
    return COUNTIES.map((county) => { const r = row(county), p = portal.get(county) || null; return { county, need: p?.current ? "portal" : "request", portal: p, decision: r.decision || "", status: r.status || "", sentAt: r.sent_at || "", answeredAt: r.answered_at || "", receivedAt: r.received_at || "", notes: r.notes || "", contact: contactOf(county), uploaded: uploaded.get(county) || 0 }; });
  }

  app.get("/api/tn/records", async (_req, res) => {
    // the first visit loads the state's list; after that only when asked
    let note = null;
    if (!db.prepare("SELECT 1 FROM tn_county_contact LIMIT 1").get()) { try { await loadStateList(); } catch (e) { note = `${e.message}. Contacts can be typed in by hand, or loaded again later.`; } }
    const rows = list(), ask = rows.filter((c) => c.need === "request"), n = (f) => ask.filter(f).length;
    res.json({ myName: settingGet("recordsMyName") || "", subject: SUBJECT, letter: LETTER, counties: rows, note, contactsAt: Number(settingGet("recordsContactsAt") || 0) || null, sheetAt: Number(settingGet("recordsSheetAt") || 0) || null, sheetFrom: settingGet("recordsSheetFrom") || "your spreadsheet", checks: CHECKS,
      counts: { all: rows.length, portal: rows.length - ask.length, undecided: n((c) => !c.decision), ignored: n((c) => c.decision === "ignore"), toSend: n((c) => c.decision === "generate" && !c.status), sent: n((c) => c.status === "sent"), answered: n((c) => c.status === "answered"), received: n((c) => c.status === "received") },
      sends: false, source: COMMISSIONS_URL.replace("?Show=All", "") });
  });
  // the letter for one county, filled in. Reading it sends nothing.
  app.get("/api/tn/records/letter", (req, res) => {
    const county = countyOf(qstr(req.query.county));
    if (!county) return fail(res, 400, "That is not a Tennessee county.");
    res.json({ county, contact: contactOf(county), ...letterFor({ county, contact: contactOf(county), myName: settingGet("recordsMyName") || "" }) });
  });
  // one county's choice, where its request stands, a note, or a corrected contact
  app.post("/api/tn/records/county", (req, res) => {
    const b = req.body || {}, county = countyOf(b.county);
    if (!county) return fail(res, 400, "That is not a Tennessee county.");
    const r = row(county), next = { ...r };
    if (b.decision !== undefined) { if (!["", "generate", "ignore"].includes(b.decision)) return fail(res, 400, "Choose to write the request, to ignore the county, or neither."); next.decision = b.decision; }
    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) return fail(res, 400, "The request is not sent, sent, answered or received.");
      next.status = b.status;
      const day = /^\d{4}-\d\d-\d\d$/.test(b.date || "") ? b.date : today();
      if (b.status === "sent") next.sent_at = r.sent_at && b.date === undefined ? r.sent_at : day;
      if (b.status === "answered") next.answered_at = r.answered_at && b.date === undefined ? r.answered_at : day;
      if (b.status === "received") next.received_at = r.received_at && b.date === undefined ? r.received_at : day;
      if (b.status === "") { next.sent_at = null; next.answered_at = null; next.received_at = null; }
      if (b.status && !next.decision) next.decision = "generate"; // a request that went out was plainly decided on
    }
    if (b.notes !== undefined) next.notes = String(b.notes || "").slice(0, 2000);
    db.prepare("INSERT OR REPLACE INTO tn_records_request (county, decision, status, sent_at, answered_at, received_at, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(county, next.decision || "", next.status || "", next.sent_at || null, next.answered_at || null, next.received_at || null, next.notes || "", now());
    if (b.contact && typeof b.contact === "object") {
      const c = contactOf(county), email = b.contact.email !== undefined ? String(b.contact.email || "").trim() : c.email;
      if (email && !EMAIL.test(email)) return fail(res, 400, "That does not look like an email address.");
      const changed = (b.contact.name !== undefined && String(b.contact.name).trim() !== c.name) || email !== c.email;
      putContact.run(county, b.contact.name !== undefined ? String(b.contact.name || "").trim().slice(0, 120) : c.name, email, b.contact.phone !== undefined ? String(b.contact.phone || "").trim().slice(0, 40) : c.phone, c.address, c.website, c.title, changed ? "typed in here" : c.source || "typed in here", b.contact.confirmed !== undefined ? (b.contact.confirmed ? 1 : 0) : changed ? 1 : c.confirmed ? 1 : 0, now(), changed ? "" : c.check, c.note);
    }
    res.json({ ok: true, county: list().find((c) => c.county === county) });
  });
  app.post("/api/tn/records/me", (req, res) => { settingSet("recordsMyName", String(req.body?.name || "").replace(/\s+/g, " ").trim().slice(0, 80)); res.json({ ok: true, myName: settingGet("recordsMyName") || "" }); });
  app.post("/api/tn/records/contacts/refresh", async (_req, res) => { try { res.json({ ok: true, ...(await loadStateList()) }); } catch (e) { fail(res, 502, e.message); } });
  // The reader's own contacts. A spreadsheet (the tab named Counties, or the first tab) is taken as confirmed. A plain
  // list (parseContactLines) carries its own mark for each county, and only the ones it saw on the county's own page
  // are confirmed. Either one takes the place of the state's list for the counties it names.
  const raw = express ? express.raw({ type: () => true, limit: "8mb" }) : (_req, _res, next) => next();
  app.post("/api/tn/records/contacts/import", raw, (req, res) => {
    try {
      const buf = req.body;
      if (Buffer.isBuffer(buf) && buf.length > 20 && buf.subarray(0, 2).toString("latin1") !== "PK" && buf.includes("|")) {
        const lines = parseContactLines(buf.toString("utf8")).map((c) => ({ ...c, county: countyOf(c.county) })).filter((c) => c.county && (c.name || c.email));
        if (!lines.length) return fail(res, 400, "No line of the list names a county with a name or an email address.");
        const source = qstr(req.query?.source).replace(/[^\w ,.'’()-]/g, "").slice(0, 80) || "your list";
        tx(() => { for (const c of lines) { const was = contactOf(c.county); putContact.run(c.county, c.name, c.email || was.email, c.phone || was.phone, was.address, was.website, was.title, source, c.check === "Y" ? 1 : 0, now(), c.check, c.notes); } });
        settingSet("recordsSheetAt", String(now())); settingSet("recordsSheetFrom", source);
        const marks = {}; for (const c of lines) marks[c.check || "none"] = (marks[c.check || "none"] || 0) + 1;
        return res.json({ ok: true, counties: lines.length, marks });
      }
      if (!Buffer.isBuffer(buf) || buf.length < 200 || buf.subarray(0, 2).toString("latin1") !== "PK") return fail(res, 400, "Send the spreadsheet as an .xlsx file, or a plain list with one county to a line: county | name | email | check | phone.");
      let rows; try { rows = xlsxRows(buf, { sheet: "Counties" }); } catch { rows = xlsxRows(buf); }
      const found = parseContactSheet(rows).map((c) => ({ ...c, county: countyOf(c.county) })).filter((c) => c.county && (c.name || c.email));
      if (!found.length) return fail(res, 400, "No county in the sheet has a name or an email address.");
      tx(() => { for (const c of found) { const was = contactOf(c.county); putContact.run(c.county, c.name || was.name, c.email || was.email, c.phone || was.phone, was.address, was.website, c.title || was.title, "your spreadsheet", 1, now()); if (c.notes) { const r = row(c.county); if (!r.notes) db.prepare("INSERT OR REPLACE INTO tn_records_request (county, decision, status, sent_at, answered_at, received_at, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(c.county, r.decision || "", r.status || "", r.sent_at || null, r.answered_at || null, r.received_at || null, c.notes, now()); } } });
      settingSet("recordsSheetAt", String(now())); settingSet("recordsSheetFrom", "your spreadsheet");
      res.json({ ok: true, counties: found.length });
    } catch (e) { fail(res, 400, e.message); }
  });
  return { list, loadStateList, letterFor: (county) => letterFor({ county, contact: contactOf(county), myName: settingGet("recordsMyName") || "" }) };
}
