// Every Tennessee bill and roll call, and the gifts the voting members received around each vote.
//
// Bills, votes and members come from LegiScan's dataset files: one ZIP per session with every bill, roll
// call and member as JSON, remade each Sunday (LegiScan API manual; CC BY 4.0). A free key is needed,
// LEGISCAN_API_KEY; legiscan.js holds the rules for using it. The General Assembly's own site asks
// automated tools to stay off it (robots.txt), so it is not read in bulk. A full load is one request per
// session, and each week's check is one, plus one for each session whose file changed.
//
// The tracker (further down) follows single bills: sponsors, committee, each step and each vote, with who
// funds the sponsors and which of those funders employ lobbyists. While a session sits the list of bills is
// looked at once a day, so a bill filed on Tuesday is here on Wednesday, and a followed bill's new steps
// are noted as moves (under the bell, and in the weekly brief).
//
// Gifts are those to the members' own state accounts, from the name index. What is shown is who gave,
// when, and how the member voted. With every bill included most gifts are near some vote, so nearness
// alone means little; the pages say so and nothing is scored.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { entries, read } from "./xlsx.js";
import { parseDonorName } from "./identity.js";
import { orgKey, tidy } from "./paid.js";
import { createLegiScan, LIMIT } from "./legiscan.js";

const DAY = 86_400_000;
const dayOf = (iso) => Math.floor(Date.parse(iso) / DAY), isoOf = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const YEA = 1, NAY = 2;
const LOADER = "3"; // raise it when store() changes, and the files on disk are read again
const HOUR = 3_600_000;
// LegiScan's status numbers, in plain words
export const STATUS = { 1: "Introduced", 2: "Passed its first chamber", 3: "Passed both chambers", 4: "Became law", 5: "Vetoed", 6: "Failed" };
const house = (c) => (c === "S" ? "Senate" : c === "H" ? "House" : "");
// where a bill sits: the committee it is in now, else the last one it was sent to
export const committeeOf = (b) => { const c = b.committee && !Array.isArray(b.committee) ? b.committee : null, r = (b.referrals || [])[(b.referrals || []).length - 1]; return c?.name ? `${house(c.chamber)} ${c.name}`.trim() : r?.name ? `${house(r.chamber)} ${r.name}`.trim() : ""; };
// a bill's steps and referrals, kept small: { h: [[date, chamber, action, major]], r: [[date, chamber, committee]] }
export const stepsOf = (b) => ({ h: (b.history || []).filter((x) => x.action).map((x) => [x.date || "", x.chamber || "", String(x.action), Number(x.importance) ? 1 : 0]), r: (b.referrals || []).map((x) => [x.date || "", x.chamber || "", x.name || ""]) });
const billNo = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^([A-Z]+)0*(\d+)$/, "$1$2");

// votes of one roll call as sorted numbers, member id × 8 + vote (1 yea, 2 nay, 3 not voting, 4 absent)
export const packVotes = (votes) => { const a = Int32Array.from((votes || []).map((v) => Number(v.people_id) * 8 + (Number(v.vote_id) || 3))).sort(); return new Uint8Array(a.buffer); };
export const unpackVotes = (blob) => { const b = Uint8Array.from(blob || []); return new Int32Array(b.buffer, 0, b.byteLength >> 2); };
export function voteOf(a, person) { let lo = 0, hi = a.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1, p = a[m] >> 3; if (p === person) return a[m] & 7; if (p < person) lo = m + 1; else hi = m - 1; } return 0; }

export const isFloor = (r) => /\bfloor\b/i.test(r.desc || "") || (!/committee/i.test(r.desc || "") && Number(r.yea || 0) + Number(r.nay || 0) + Number(r.nv || 0) >= (/^H/i.test(r.chamber || "") ? 50 : 17));
// the vote that decides a bill, rather than an amendment or a motion along the way
// (the House names the bill's stage in every vote: "MOTION TO CONSIDER AMENDMENT # 1 BY … PASSAGE ON THIRD CONSIDERATION")
const ALONG = /\bamend(ment)?s?\b[\s#]*[\d, &#()]*\s*(by|from)\b|\badopt amend|\btable\b|previous question|reconsider|suspend|\bdefer|\b(re-?)?refer\b|limit debate|non-?\s?concur|refuse/i;
export const isPassage = (d) => /third (and final )?(consideration|reading)|\bpassage\b|concur|conference|\badopt/i.test(d || "") && !ALONG.test(d || "");

const plain = (s) => String(s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ'’.]/g, "").replace(/[^A-Z ]+/g, " ").replace(/\s+/g, " ").trim();
const partyOf = (p) => String(p || "").trim().slice(0, 1).toUpperCase();
// Which state accounts are a member's: same last name, and either the first name (or nickname) fits or
// it is the same chamber and district. The party must not disagree. An account two members fit equally
// goes to neither.
export function matchMembers(people, accounts) {
  const byLast = new Map();
  for (const a of accounts) { const p = parseDonorName(a.name); if (p.person) (byLast.get(plain(p.last)) || byLast.set(plain(p.last), []).get(plain(p.last))).push({ ...a, p }); }
  const claims = new Map(); // account → [{ person, score }]
  for (const m of people) {
    const firsts = [m.first, m.nickname, ...String(m.middle || "").split(" ")].map((f) => plain(f).split(" ")[0]).filter((f) => f.length > 1);
    const seat = String(m.district || "").match(/([HS])D?-?0*(\d+)/i);
    for (const a of byLast.get(plain(m.last)) || []) {
      if (partyOf(m.party) && partyOf(a.party) && partyOf(m.party) !== partyOf(a.party)) continue;
      const given = plain(a.p.given).split(" ");
      const named = firsts.some((f) => given.some((g) => g.length > 1 && (g === f || (Math.min(g.length, f.length) >= 3 && (g.startsWith(f) || f.startsWith(g))))));
      const seated = !!seat && Number(a.district) === Number(seat[2]) && (seat[1].toUpperCase() === "H" ? /^House/i : /^Senate/i).test(a.office || "");
      const score = (named ? 2 : 0) + (seated ? 2 : 0);
      if (score) (claims.get(a.tn_id) || claims.set(a.tn_id, []).get(a.tn_id)).push({ person: m.people_id, score });
    }
  }
  const out = new Map();
  for (const [rid, list] of claims) {
    list.sort((a, b) => b.score - a.score);
    if (list[1] && list[1].score === list[0].score) continue;
    (out.get(list[0].person) || out.set(list[0].person, []).get(list[0].person)).push(rid);
  }
  return out;
}

export function registerBills(app, { db, names, paid, lobbyIndex = async () => ({ employers: new Map() }), settingGet, settingSet, dir, fetcher, now = Date.now, gap, key = () => (process.env.LEGISCAN_API_KEY || "").trim(), background = true, alertAdd = null }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ls_session (session_id INTEGER PRIMARY KEY, name TEXT, year_start INTEGER, year_end INTEGER, special INTEGER, hash TEXT, dataset_date TEXT, loaded_at INTEGER, bills INTEGER, rolls INTEGER);
    CREATE TABLE IF NOT EXISTS ls_person (people_id INTEGER PRIMARY KEY, name TEXT, first TEXT, middle TEXT, last TEXT, nickname TEXT, party TEXT, role TEXT, district TEXT);
    CREATE TABLE IF NOT EXISTS ls_bill (bill_id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, number TEXT, title TEXT, descr TEXT, status INTEGER, status_date TEXT, url TEXT, state_link TEXT, subjects TEXT, same_as TEXT);
    CREATE INDEX IF NOT EXISTS idx_ls_bill_session ON ls_bill(session_id);
    CREATE TABLE IF NOT EXISTS ls_roll (roll_id INTEGER PRIMARY KEY, bill_id INTEGER NOT NULL, session_id INTEGER NOT NULL, date TEXT, chamber TEXT, descr TEXT, yea INTEGER, nay INTEGER, nv INTEGER, absent INTEGER, passed INTEGER, floor INTEGER, votes BLOB);
    CREATE INDEX IF NOT EXISTS idx_ls_roll_bill ON ls_roll(bill_id);
    CREATE INDEX IF NOT EXISTS idx_ls_roll_floor ON ls_roll(session_id, floor);`);
  try { db.exec("ALTER TABLE ls_person ADD COLUMN year INTEGER"); } catch { /* already there */ }
  for (const c of ["committee TEXT", "last_action TEXT", "last_action_date TEXT", "hash TEXT", "history TEXT"]) try { db.exec(`ALTER TABLE ls_bill ADD COLUMN ${c}`); } catch { /* already there */ }
  db.exec(`
    CREATE TABLE IF NOT EXISTS ls_sponsor (bill_id INTEGER NOT NULL, people_id INTEGER NOT NULL, kind INTEGER, ord INTEGER, PRIMARY KEY (bill_id, people_id));
    CREATE INDEX IF NOT EXISTS idx_ls_sponsor_person ON ls_sponsor(people_id);
    CREATE TABLE IF NOT EXISTS ls_follow (bill_id INTEGER PRIMARY KEY, added_at INTEGER NOT NULL, seen_at INTEGER);
    CREATE TABLE IF NOT EXISTS ls_move (id INTEGER PRIMARY KEY, bill_id INTEGER NOT NULL, date TEXT, chamber TEXT, action TEXT NOT NULL, found_at INTEGER NOT NULL, fresh INTEGER NOT NULL DEFAULT 1, UNIQUE (bill_id, date, action));
    CREATE INDEX IF NOT EXISTS idx_ls_move_found ON ls_move(found_at);`);
  if (settingGet("lsLoader") !== LOADER) { db.exec("UPDATE ls_session SET hash = ''"); settingSet("lsLoader", LOADER); }
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  const qstr = (v) => (typeof v === "string" ? v : "");
  const round = (v) => Math.round((v || 0) * 100) / 100;
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const breathe = () => new Promise((r) => setTimeout(r, 15)); // other requests are answered between batches
  const load = { running: false, session: null, done: 0, total: 0 };
  const scan = createLegiScan({ db, dir, key, settingGet, settingSet, fetcher, now, gap });
  let version = 1;

  // ---- loading ----
  const insert = {};
  const put = (name, sql) => (insert[name] ||= db.prepare(sql));
  // one bill as LegiScan gives it (in a weekly file, or from getBill), with its sponsors; steps are kept for the
  // two newest sessions and for any followed bill, and read from the kept file for the rest
  function putBill(b, sessionId, keepSteps) {
    const steps = stepsOf(b), last = steps.h[steps.h.length - 1];
    put("bill", "INSERT OR REPLACE INTO ls_bill (bill_id, session_id, number, title, descr, status, status_date, url, state_link, subjects, same_as, committee, last_action, last_action_date, hash, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(b.bill_id, sessionId, b.bill_number, b.title || "", b.description || "", Number(b.status) || 0, b.status_date || "", b.url || "", b.state_link || "",
        JSON.stringify((b.subjects || []).map((s) => s.subject_name)), JSON.stringify((b.sasts || []).filter((s) => [1, 5].includes(Number(s.type_id))).map((s) => s.sast_bill_number)),
        committeeOf(b), last?.[2] || "", last?.[0] || "", b.change_hash || "", keepSteps ? JSON.stringify(steps) : null);
    put("unsponsor", "DELETE FROM ls_sponsor WHERE bill_id = ?").run(b.bill_id);
    (b.sponsors || []).forEach((s, i) => { if (s.people_id) put("sponsor", "INSERT OR REPLACE INTO ls_sponsor VALUES (?, ?, ?, ?)").run(b.bill_id, s.people_id, Number(s.sponsor_type_id) || 0, Number(s.sponsor_order) || i + 1); });
    return steps;
  }
  // a followed bill's steps not seen before are its moves; the ones there when it was first followed are not news
  function noteMoves(id, number, steps, baseline = false) {
    const ins = put("move", "INSERT OR IGNORE INTO ls_move (bill_id, date, chamber, action, found_at, fresh) VALUES (?, ?, ?, ?, ?, ?)"), news = [];
    for (const [date, chamber, action] of steps?.h || []) if (Number(ins.run(id, date, chamber, action, now(), baseline ? 0 : 1).changes) && !baseline) news.push({ date, chamber, action });
    if (news.length && alertAdd) alertAdd(news.slice(-6).map((m) => ({ kind: "bill", subject: number, detail: `${m.action}${m.date ? ` (${m.date})` : ""}`, ref: `bill:${id}:${m.date}:${crypto.createHash("sha1").update(m.action).digest("hex").slice(0, 10)}` })));
    return news;
  }
  const followedIds = () => new Set(db.prepare("SELECT bill_id id FROM ls_follow").all().map((r) => r.id));
  const recent = (session) => Number(session.year_end) >= new Date(now()).getFullYear() - 1;
  async function store(session, zip) {
    const files = [...entries(zip)].filter(([n]) => /\.json$/i.test(n)), seen = new Set(), voted = new Set(), followed = followedIds(), keep = recent(session);
    let bills = 0, rolls = 0;
    load.total = files.length; load.done = 0;
    for (let i = 0; i < files.length; i += 250) {
      tx(() => {
        for (const [, e] of files.slice(i, i + 250)) {
          const d = JSON.parse(read(zip, e));
          if (d.bill) {
            const b = d.bill, mine = followed.has(Number(b.bill_id)), steps = putBill(b, session.session_id, keep || mine);
            if (mine) noteMoves(b.bill_id, b.bill_number, steps);
            seen.add(Number(b.bill_id)); bills++;
          } else if (d.roll_call) {
            const r = d.roll_call, year = Number(String(r.date || "").slice(0, 4));
            if (year < session.year_start || year > session.year_end) continue; // a few votes of an earlier session are filed under a later bill of the same number
            put("roll", "INSERT OR REPLACE INTO ls_roll VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(r.roll_call_id, r.bill_id, session.session_id, r.date || "", r.chamber || "", r.desc || "", Number(r.yea) || 0, Number(r.nay) || 0, Number(r.nv) || 0, Number(r.absent) || 0, Number(r.passed) || 0, isFloor(r) ? 1 : 0, packVotes(r.votes));
            voted.add(Number(r.roll_call_id)); rolls++;
          } else if (d.person) {
            const p = d.person, t = (v) => String(v ?? "").trim();
            // each file has the member's seat at the time, and the newest one is kept
            put("person", `INSERT INTO ls_person (people_id, name, first, middle, last, nickname, party, role, district, year) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (people_id) DO UPDATE SET name = excluded.name, first = excluded.first, middle = excluded.middle,
              last = excluded.last, nickname = excluded.nickname, party = excluded.party, role = excluded.role, district = excluded.district, year = excluded.year WHERE excluded.year >= COALESCE(ls_person.year, 0)`).run(p.people_id, t(p.name), t(p.first_name), t(p.middle_name), t(p.last_name), t(p.nickname), t(p.party), t(p.role), t(p.district), session.year_end);
          }
        }
      });
      load.done = Math.min(files.length, i + 250);
      await breathe();
    }
    if (!bills) throw new Error(`the ${session.session_name} file held no bills`);
    tx(() => { // bills and votes no longer in the session's file
      for (const r of db.prepare("SELECT roll_id id FROM ls_roll WHERE session_id = ?").all(session.session_id)) if (!voted.has(r.id)) db.prepare("DELETE FROM ls_roll WHERE roll_id = ?").run(r.id);
      // a bill the daily list brought that no weekly file has held yet (hash 'list') is newer than this file: it stays
      for (const r of db.prepare("SELECT bill_id id FROM ls_bill WHERE session_id = ? AND COALESCE(hash, '') != 'list'").all(session.session_id)) if (!seen.has(r.id)) { db.prepare("DELETE FROM ls_roll WHERE bill_id = ?").run(r.id); db.prepare("DELETE FROM ls_sponsor WHERE bill_id = ?").run(r.id); db.prepare("DELETE FROM ls_bill WHERE bill_id = ?").run(r.id); }
      db.prepare("INSERT OR REPLACE INTO ls_session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(session.session_id, session.session_name || "", session.year_start, session.year_end, Number(session.special) || 0, session.dataset_hash, session.dataset_date || "", now(), bills, rolls);
    });
    version++;
    return { bills, rolls };
  }
  // sessions whose newest file is not loaded yet
  const behind = (list) => { const have = new Map(db.prepare("SELECT session_id id, hash FROM ls_session").all().map((r) => [r.id, r.hash])); return list.filter((s) => have.get(s.session_id) !== s.dataset_hash).sort((a, b) => b.year_start - a.year_start || b.session_id - a.session_id); }; // newest first
  async function sync() {
    if (load.running) return;
    Object.assign(load, { running: true, session: "the list of sessions", done: 0, total: 0 });
    const before = scan.used();
    let trouble = null;
    try {
      for (const s of behind(await scan.sessions())) {
        load.session = s.session_name;
        try {
          const n = await store(s, await scan.dataset(s));
          await scan.dropOlder(s);
          console.log(`[bills] ${s.session_name}: ${n.bills.toLocaleString()} bills, ${n.rolls.toLocaleString()} roll calls`);
        } catch (e) { if (e.stop) throw e; trouble = e.message; console.warn("[bills]", e.message); } // one bad file does not hold up the other sessions
      }
      if (trouble) scan.setFault(trouble); else scan.clearFault();
    } catch (e) { if (!e.stop) scan.setFault(e.message); console.warn("[bills]", e.message); }
    finally { load.running = false; load.session = null; if (scan.used() !== before) console.log(`[bills] LegiScan requests this month: ${scan.used()}`); }
  }
  const waiting = () => !!key() && (!scan.current() || behind(scan.listed().sessions).length > 0);
  // looks every hour whether a Sunday has passed or a session is unread, which asks LegiScan nothing; after a failure, waits a day
  function sweep() {
    if (load.running || !waiting() || now() < (scan.fault()?.at || 0) + DAY) return;
    sync();
  }
  if (background) { setTimeout(sweep, 90_000).unref(); setInterval(sweep, 3_600_000).unref(); }

  // ---- members and their accounts ----
  let peopleMemo = null;
  function members() {
    const tag = `${version}|${db.prepare("SELECT COUNT(*) n FROM tn_entity").get().n}`;
    if (peopleMemo?.tag === tag) return peopleMemo;
    const people = new Map(db.prepare("SELECT * FROM ls_person").all().map((p) => [p.people_id, p]));
    const accounts = matchMembers([...people.values()], db.prepare("SELECT tn_id, MAX(year) year, name, party, office, district FROM tn_entity WHERE kind = 'candidate' GROUP BY tn_id").all());
    const owner = new Map([...accounts].flatMap(([p, rids]) => rids.map((r) => [r, p])));
    return (peopleMemo = { tag, people, accounts, owner });
  }

  // ---- gifts by account, in date order with running totals, so a window is two look-ups ----
  let givenMemo = { tag: "" };
  function given(rid) {
    const ix = names.handle(), tag = paid.tag();
    if (givenMemo.tag !== tag) givenMemo = { tag, map: new Map(), q: ix.prepare("SELECT date, amount, okey FROM gift WHERE rid = ? AND date != '' ORDER BY date") };
    let g = givenMemo.map.get(rid);
    if (!g) {
      const rows = givenMemo.q.all(rid);
      g = { day: new Int32Array(rows.length), all: new Float64Array(rows.length + 1), paid: new Float64Array(rows.length + 1) };
      rows.forEach((r, i) => { g.day[i] = dayOf(r.date); g.all[i + 1] = g.all[i] + r.amount; const p = paid.payeeOf(r.okey); g.paid[i + 1] = g.paid[i] + (p && !p.public ? r.amount : 0); });
      givenMemo.map.set(rid, g);
    }
    return g;
  }
  const at = (a, d) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < d) lo = m + 1; else hi = m; } return lo; };

  // ---- the deciding floor vote of each bill in each chamber, kept in memory in date order ----
  let rollMemo = null;
  function deciding() {
    if (rollMemo?.version === version) return rollMemo;
    const last = new Map();
    for (const r of db.prepare("SELECT roll_id, bill_id, session_id, date, chamber, descr, yea, nay, passed, votes FROM ls_roll WHERE floor = 1 ORDER BY date, roll_id").iterate()) {
      if (!r.date || !r.votes?.length) continue; // a voice vote names no one, and Node 22 stores that as null
      const k = `${r.bill_id}|${r.chamber}`, was = last.get(k), p = isPassage(r.descr);
      if (!was || p || !was.passage) last.set(k, { id: r.roll_id, bill: r.bill_id, session: r.session_id, date: r.date, day: dayOf(r.date), chamber: r.chamber, descr: r.descr, yea: r.yea, nay: r.nay, passed: r.passed, passage: p, votes: unpackVotes(r.votes) });
    }
    const list = [...last.values()].sort((a, b) => a.day - b.day);
    const bySession = new Map();
    for (const r of list) (bySession.get(r.session) || bySession.set(r.session, []).get(r.session)).push(r);
    return (rollMemo = { version, list, days: Int32Array.from(list.map((r) => r.day)), bySession });
  }
  const window = (req) => Math.min(365, Math.max(7, Number(req.query.days) || 90));
  const need = (res) => { if (!db.prepare("SELECT 1 FROM ls_roll LIMIT 1").get()) { fail(res, 409, "No bill votes are loaded yet."); return false; } if (!names.handle()) { fail(res, 503, "The index of state gifts is being built. Try again in a minute."); return false; } return true; };
  const contested = (r) => r.nay >= 5 && r.nay / Math.max(1, r.yea + r.nay) >= 0.1;

  function status() {
    const sessions = db.prepare("SELECT session_id id, name, year_start, year_end, special, dataset_date date, loaded_at loadedAt, bills, rolls FROM ls_session ORDER BY year_start DESC, session_id DESC").all();
    const m = sessions.length ? members() : null;
    return { key: !!key(), running: load.running, session: load.session, done: load.done, total: load.total, error: scan.fault()?.why || null, checkedAt: scan.listed()?.at || null, sessions,
      waiting: waiting(), askAt: scan.fault()?.until || null, next: scan.next(), used: scan.used(), cap: scan.cap, limit: LIMIT,
      members: m?.people.size || 0, matched: m?.accounts.size || 0 };
  }
  app.get("/api/tn/votes/status", (_req, res) => res.json(status()));
  app.post("/api/tn/votes/load", (_req, res) => {
    if (!key()) return fail(res, 409, "Put a LegiScan key in .env as LEGISCAN_API_KEY, then restart the app.");
    sync();
    res.json(status());
  });

  let listMemo = new Map();
  app.get("/api/tn/votes/bills", (req, res) => {
    if (!need(res)) return undefined;
    const days = window(req), d = deciding(), sessions = [...d.bySession.keys()], m = members();
    const newest = db.prepare("SELECT session_id id FROM ls_session ORDER BY year_start DESC, special, session_id DESC").all().map((r) => r.id).find((id) => d.bySession.has(id));
    const session = sessions.includes(Number(req.query.session)) ? Number(req.query.session) : newest;
    const tag = `${session}|${days}|${version}|${paid.tag()}`;
    let rows = listMemo.get(tag);
    if (!rows) {
      const bills = new Map(db.prepare("SELECT bill_id id, number, title, descr, status, subjects, same_as FROM ls_bill WHERE session_id = ?").all(session).map((b) => [b.id, b])), out = new Map();
      for (const r of d.bySession.get(session) || []) {
        const b = bills.get(r.bill);
        if (!b) continue;
        let before = 0, after = 0, paidBefore = 0, paidAfter = 0;
        for (const v of r.votes) {
          if ((v & 7) !== YEA && (v & 7) !== NAY) continue;
          for (const rid of m.accounts.get(v >> 3) || []) {
            const g = given(rid), a = at(g.day, r.day - days), z = at(g.day, r.day), e = at(g.day, r.day + days + 1);
            before += g.all[z] - g.all[a]; after += g.all[e] - g.all[z]; paidBefore += g.paid[z] - g.paid[a]; paidAfter += g.paid[e] - g.paid[z];
          }
        }
        const x = out.get(b.id) || out.set(b.id, { id: b.id, number: b.number, title: b.title, descr: b.descr.slice(0, 400), status: b.status, subjects: JSON.parse(b.subjects || "[]"), same: JSON.parse(b.same_as || "[]"), votes: [], date: "", nay: 0, contested: false, before: 0, after: 0, paidBefore: 0, paidAfter: 0 }).get(b.id);
        x.votes.push({ roll: r.id, date: r.date, chamber: r.chamber, yea: r.yea, nay: r.nay, passed: r.passed });
        if (r.date > x.date) x.date = r.date;
        x.nay += r.nay; x.contested ||= contested(r);
        x.before += before; x.after += after; x.paidBefore += paidBefore; x.paidAfter += paidAfter;
      }
      rows = [...out.values()].map((x) => ({ ...x, before: round(x.before), after: round(x.after), paidBefore: round(x.paidBefore), paidAfter: round(x.paidAfter) }));
      if (listMemo.size > 12) listMemo = new Map();
      listMemo.set(tag, rows);
    }
    const words = qstr(req.query.q).toUpperCase().split(/\s+/).filter(Boolean), subject = qstr(req.query.subject), hard = req.query.contested === "1";
    const num = (s) => String(s).replace(/([A-Z]+)0*(\d+)/, "$1$2");
    const list = rows.filter((r) => (!hard || r.contested) && (!subject || r.subjects.includes(subject)) && (!words.length || words.every((w) => `${r.title} ${r.descr} ${r.subjects.join(" ")}`.toUpperCase().includes(w) || [r.number, ...r.same].some((n) => num(n) === num(w)))));
    const by = { date: (a, b) => b.date.localeCompare(a.date), nay: (a, b) => b.nay - a.nay, before: (a, b) => b.before - a.before, after: (a, b) => b.after - a.after, paid: (a, b) => b.paidBefore + b.paidAfter - a.paidBefore - a.paidAfter };
    list.sort((a, b) => (by[req.query.sort] || by.date)(a, b) || b.date.localeCompare(a.date) || a.id - b.id);
    const tally = new Map();
    for (const r of rows) for (const s of r.subjects) tally.set(s, (tally.get(s) || 0) + 1);
    const off = Math.max(0, Number(req.query.offset) || 0), count = (c) => (d.bySession.get(session) || []).filter((r) => r.chamber === c).length, h = count("H"), s = count("S");
    return res.json({ session, days, without: h < s / 20 ? "House" : s < h / 20 ? "Senate" : null, total: list.length, all: rows.length, contested: rows.filter((r) => r.contested).length, rows: list.slice(off, off + 60), offset: off, subjects: [...tally].sort((a, b) => a[0].localeCompare(b[0])).map(([name, n]) => ({ name, n })) });
  });

  app.get("/api/tn/votes/bill", async (req, res) => {
    if (!need(res)) return undefined;
    const b = db.prepare("SELECT b.*, s.name session_name FROM ls_bill b JOIN ls_session s ON s.session_id = b.session_id WHERE bill_id = ?").get(Number(req.query.id) || 0);
    if (!b) return fail(res, 404, "That bill is not on file.");
    const rolls = db.prepare("SELECT roll_id id, date, chamber, descr, yea, nay, nv, absent, passed, floor, votes FROM ls_roll WHERE bill_id = ? ORDER BY date, roll_id").all(b.bill_id);
    const main = deciding().list.filter((r) => r.bill === b.bill_id), days = window(req), m = members(), ix = names.handle();
    const roll = rolls.find((r) => r.id === Number(req.query.roll)) || rolls.find((r) => r.id === main.sort((x, y) => y.nay - x.nay || y.yea - x.yea)[0]?.id) || rolls[rolls.length - 1];
    const out = { id: b.bill_id, number: b.number, title: b.title, descr: b.descr, status: b.status, statusDate: b.status_date, url: b.url, stateLink: b.state_link, subjects: JSON.parse(b.subjects || "[]"), same: JSON.parse(b.same_as || "[]"), session: b.session_name, days,
      rolls: rolls.map(({ votes, ...r }) => ({ ...r, floor: !!r.floor, deciding: main.some((x) => x.id === r.id) })), roll: roll?.id || null, members: [], donors: [], totals: null };
    if (!roll) return res.json(out);
    const lob = await lobbyIndex().catch(() => ({ employers: new Map() })), lobbies = new Set([...(lob.employers?.values() || [])].map((e) => orgKey(e.name)));
    const day = dayOf(roll.date), from = isoOf(day - days), to = isoOf(day + days), donors = new Map(), sides = { yea: { members: 0, matched: 0, before: 0, after: 0 }, nay: { members: 0, matched: 0, before: 0, after: 0 } };
    const q = ix.prepare("SELECT date, amount, dk, name, okey, self, employer FROM gift WHERE rid = ? AND date BETWEEN ? AND ?");
    for (const v of unpackVotes(roll.votes)) {
      const p = m.people.get(v >> 3), vote = v & 7, rids = m.accounts.get(v >> 3) || [], side = vote === YEA ? "yea" : vote === NAY ? "nay" : null;
      const row = { id: v >> 3, name: p?.name || `Member ${v >> 3}`, party: p?.party || "", district: p?.district || "", vote, rids, before: 0, after: 0, gifts: 0 };
      for (const rid of rids) for (const g of q.all(rid, from, to)) {
        const when = g.date < roll.date ? "before" : "after";
        row[when] += g.amount; row.gifts++;
        if (!side) continue;
        const k = g.self ? `O|${g.okey || g.name}` : g.dk;
        const d = donors.get(k) || donors.set(k, { name: tidy(g.name), dk: g.dk, self: Boolean(g.self), employer: g.employer, okey: g.okey, before: 0, after: 0, gifts: 0, yea: 0, nay: 0, yeaTo: new Set(), nayTo: new Set(), closest: null }).get(k);
        d[when] += g.amount; d.gifts++; d[side] += g.amount; d[`${side}To`].add(v >> 3);
        const off = dayOf(g.date) - day;
        if (d.closest == null || Math.abs(off) < Math.abs(d.closest)) d.closest = off;
      }
      if (side) { const s = sides[side]; s.members++; if (rids.length) s.matched++; s.before += row.before; s.after += row.after; }
      out.members.push({ ...row, before: round(row.before), after: round(row.after) });
    }
    for (const s of Object.values(sides)) { s.before = round(s.before); s.after = round(s.after); }
    out.totals = sides;
    out.donorCount = donors.size;
    const only = qstr(req.query.only), words = qstr(req.query.q).toUpperCase().trim();
    out.donors = [...donors.values()].map(({ yeaTo, nayTo, ...d }) => { const { okey } = d, p = paid.payeeOf(okey); return { ...d, before: round(d.before), after: round(d.after), yea: round(d.yea), nay: round(d.nay), yeaN: yeaTo.size, nayN: nayTo.size, lobbies: !!okey && lobbies.has(okey), paid: p && !p.public ? { key: p.key, name: p.name } : null }; })
      .filter((d) => (only === "paid" ? d.paid : only === "lobbies" ? d.lobbies : only === "orgs" ? d.self : true) && (!words || `${d.name} ${d.employer || ""}`.toUpperCase().includes(words)))
      .sort((x, y) => y.before + y.after - x.before - x.after);
    out.shown = out.donors.length;
    out.donors = out.donors.slice(0, 250);
    return res.json(out);
  });

  // one donor's gifts to legislators, and the bills those legislators decided within the window
  app.get("/api/tn/votes/donor", (req, res) => {
    if (!need(res)) return undefined;
    const ix = names.handle(), days = window(req), m = members(), dk = qstr(req.query.dk), org = qstr(req.query.org), rid = qstr(req.query.rid), all = req.query.contested !== "1";
    if (!dk && !org) return fail(res, 400, "Name a donor.");
    const gifts = (org ? ix.prepare("SELECT rid, date, amount, name FROM gift WHERE okey = ? AND self = 1 AND date != ''").all(org) : [...new Set(dk.split(","))].slice(0, 12).flatMap((k) => ix.prepare("SELECT rid, date, amount, name FROM gift WHERE dk = ? AND date != ''").all(k))).filter((g) => m.owner.has(g.rid) && (!rid || g.rid === rid));
    const d = deciding(), hits = new Map();
    for (const g of gifts) {
      const person = m.owner.get(g.rid), day = dayOf(g.date);
      for (let i = at(d.days, day - days); i < d.list.length && d.list[i].day <= day + days; i++) {
        const r = d.list[i], v = voteOf(r.votes, person);
        if ((v !== YEA && v !== NAY) || (!all && !contested(r))) continue;
        const h = hits.get(r.id) || hits.set(r.id, { r, before: 0, after: 0, yea: 0, nay: 0, yeaTo: new Set(), nayTo: new Set(), closest: null }).get(r.id);
        h[day < r.day ? "before" : "after"] += g.amount;
        if (v === YEA) { h.yea += g.amount; h.yeaTo.add(person); } else { h.nay += g.amount; h.nayTo.add(person); }
        const off = day - r.day;
        if (h.closest == null || Math.abs(off) < Math.abs(h.closest)) h.closest = off;
      }
    }
    const list = [...hits.values()].sort((a, b) => b.before + b.after - a.before - a.after || b.r.day - a.r.day);
    const bill = db.prepare("SELECT b.number, b.title, b.subjects, s.name session FROM ls_bill b JOIN ls_session s ON s.session_id = b.session_id WHERE b.bill_id = ?"), q = qstr(req.query.q).toUpperCase().split(/\s+/).filter(Boolean), rows = [];
    let matched = 0;
    for (const h of list) {
      const b = bill.get(h.r.bill);
      if (!b || (q.length && !q.every((w) => `${b.number} ${b.title} ${b.subjects}`.toUpperCase().includes(w)))) continue;
      matched++;
      if (rows.length < 150) rows.push({ bill: h.r.bill, roll: h.r.id, number: b.number, title: b.title, session: b.session, date: h.r.date, chamber: h.r.chamber, yeas: h.r.yea, nays: h.r.nay, passed: h.r.passed, before: round(h.before), after: round(h.after), yea: round(h.yea), nay: round(h.nay), yeaN: h.yeaTo.size, nayN: h.nayTo.size, closest: h.closest });
    }
    const who = new Map();
    for (const g of gifts) { const p = m.owner.get(g.rid), x = who.get(p) || who.set(p, { id: p, name: m.people.get(p)?.name, party: m.people.get(p)?.party, district: m.people.get(p)?.district, total: 0, gifts: 0 }).get(p); x.total += g.amount; x.gifts++; }
    return res.json({ name: tidy(gifts[0]?.name || ""), days, gifts: gifts.length, total: round(gifts.reduce((a, g) => a + g.amount, 0)), recipients: [...who.values()].map((x) => ({ ...x, total: round(x.total) })).sort((a, b) => b.total - a.total), votes: matched, rows });
  });

  // for the donor's own page: how many gifts went to people who vote, or null
  function giftsToMembers(dk, orgName) {
    const ix = names.handle();
    if (!ix || !db.prepare("SELECT 1 FROM ls_roll LIMIT 1").get()) return null;
    const okey = orgName ? orgKey(orgName) : "", m = members(), l = ix.prepare("SELECT rid, amount, okey FROM gift WHERE dk = ?").all(dk).filter((g) => m.owner.has(g.rid));
    return l.length ? { gifts: l.length, total: round(l.reduce((a, g) => a + g.amount, 0)), members: new Set(l.map((g) => m.owner.get(g.rid))).size, ...(orgName ? { org: l.find((g) => g.okey)?.okey || okey } : { dk }) } : null;
  }
  // one member's votes on the deciding floor vote of each bill, newest first: { n, rows } (for the profile page)
  const VOTE = { 1: "yes", 2: "no", 3: "present, not voting", 4: "absent" };
  function votesOf(person, { limit = 300, cycle = "" } = {}) {
    if (!db.prepare("SELECT 1 FROM ls_roll LIMIT 1").get()) return null;
    const d = deciding(), bill = db.prepare("SELECT number, title FROM ls_bill WHERE bill_id = ?"), rows = [];
    let n = 0;
    for (let i = d.list.length - 1; i >= 0; i--) {
      const r = d.list[i], v = voteOf(r.votes, person), y = Number(String(r.date).slice(0, 4));
      if (!v || (cycle && String(y + (y % 2)) !== String(cycle))) continue;
      n++;
      if (rows.length < limit) { const b = bill.get(r.bill) || {}; rows.push({ date: r.date, bill: r.bill, roll: r.id, number: b.number || "", title: b.title || "", chamber: r.chamber, vote: VOTE[v] || "not recorded", passed: !!r.passed, yeas: r.yea, nays: r.nay }); }
    }
    return { n, rows };
  }
  // =====================================================================================
  //  The tracker: single bills, followed
  // =====================================================================================
  const stepsStored = (b) => { try { return b.history ? JSON.parse(b.history) : null; } catch { return null; } };
  // a bill of an older session: its steps are read from the session's kept file, which asks LegiScan nothing
  async function fromFile(b) {
    const n = (await fs.promises.readdir(dir).catch(() => [])).find((x) => x.startsWith(`${b.session_id}-`) && x.endsWith(".zip"));
    if (!n) return null;
    const zip = await fs.promises.readFile(path.join(dir, n)), want = `/bill/${b.number}.json`;
    for (const [name, e] of entries(zip)) if (name.endsWith(want)) { try { return JSON.parse(read(zip, e)).bill || null; } catch { return null; } }
    return null;
  }
  const stepsFor = async (b) => stepsStored(b) || (await fromFile(b).then((full) => (full ? stepsOf(full) : null)).catch(() => null)) || { h: [], r: [] };
  const live = () => { const y = new Date(now()).getFullYear(); return db.prepare("SELECT session_id id, name, year_start, year_end FROM ls_session WHERE year_start <= ? AND year_end >= ? ORDER BY special, year_start DESC, session_id DESC").all(y + 1, y)[0] || null; };

  // Once a day while a session sits: the list of its bills (one request), which brings bills filed since the
  // weekly file and each bill's latest step; then, only for followed bills that changed, the bill itself and
  // any new vote on it. { added, moved, asked } or null when it is not time.
  const daily = { running: false, at: Number(settingGet("billDailyAt")) || null, added: 0, moved: 0, error: null };
  async function check({ force = false } = {}) {
    const s = live();
    if (!key() || !s || load.running || daily.running || settingGet("billDaily") === "off") return null;
    if (!force && now() - (Number(settingGet("billDailyAt")) || 0) < 20 * HOUR) return null;
    if (now() < (scan.fault()?.until || 0)) return null;
    daily.running = true; daily.error = null;
    try {
      const list = await scan.masterList(s.id);
      if (!list) return null;
      const have = new Map(db.prepare("SELECT bill_id id, hash, last_action a, last_action_date d, status FROM ls_bill WHERE session_id = ?").all(s.id).map((r) => [r.id, r])), followed = followedIds(), changed = [];
      let added = 0;
      tx(() => {
        for (const b of list) {
          const id = Number(b.bill_id), was = have.get(id);
          if (!was) { put("fresh", "INSERT OR IGNORE INTO ls_bill (bill_id, session_id, number, title, descr, status, status_date, url, state_link, subjects, same_as, committee, last_action, last_action_date, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '[]', '[]', '', ?, ?, 'list')").run(id, s.id, b.number, b.title || "", b.description || "", Number(b.status) || 0, b.status_date || "", b.url || "", b.last_action || "", b.last_action_date || ""); added++; }
          else if ((b.last_action || "") !== (was.a || "") || (b.last_action_date || "") !== (was.d || "") || (Number(b.status) || 0) !== was.status) put("step", "UPDATE ls_bill SET status = ?, status_date = ?, last_action = ?, last_action_date = ? WHERE bill_id = ?").run(Number(b.status) || 0, b.status_date || "", b.last_action || "", b.last_action_date || "", id);
          if (followed.has(id) && String(b.change_hash || "") !== String(was?.hash || "")) changed.push(id);
        }
      });
      let moved = 0, asked = 0;
      for (const id of changed.slice(0, 12)) {
        const full = await scan.bill(id);
        if (!full) continue;
        asked++;
        const news = tx(() => noteMoves(id, full.bill_number, putBill(full, s.id, true)));
        moved += news.length;
        for (const v of (full.votes || []).slice(-6)) { // a vote taken since the weekly file
          if (db.prepare("SELECT 1 FROM ls_roll WHERE roll_id = ?").get(Number(v.roll_call_id))) continue;
          const r = await scan.rollCall(v.roll_call_id);
          if (r) { asked++; put("roll", "INSERT OR REPLACE INTO ls_roll VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(r.roll_call_id, r.bill_id, s.id, r.date || "", r.chamber || "", r.desc || "", Number(r.yea) || 0, Number(r.nay) || 0, Number(r.nv) || 0, Number(r.absent) || 0, Number(r.passed) || 0, isFloor(r) ? 1 : 0, packVotes(r.votes)); }
        }
      }
      if (added || moved) version++;
      settingSet("billDailyAt", String(now()));
      Object.assign(daily, { at: now(), added, moved });
      if (added || moved || asked) console.log(`[bills] daily list for ${s.name}: ${added} new bill${added === 1 ? "" : "s"}, ${moved} move${moved === 1 ? "" : "s"} on followed bills, ${asked + 1} LegiScan request${asked ? "s" : ""}`);
      return { added, moved, asked };
    } catch (e) { daily.error = e.message; if (!e.stop) console.warn("[bills] daily list:", e.message); return null; }
    finally { daily.running = false; }
  }
  if (background) { setTimeout(() => check().catch(() => {}), 150_000).unref(); setInterval(() => check().catch(() => {}), HOUR).unref(); }

  const sponsorsOf = (ids) => {
    const out = new Map();
    if (!ids.length) return out;
    for (const r of db.prepare(`SELECT s.bill_id b, s.people_id id, s.kind, s.ord, p.name, p.party, p.district, p.role FROM ls_sponsor s LEFT JOIN ls_person p ON p.people_id = s.people_id WHERE s.bill_id IN (${ids.map(() => "?").join(",")}) ORDER BY s.kind, s.ord`).all(...ids))
      (out.get(r.b) || out.set(r.b, []).get(r.b)).push({ id: r.id, name: r.name || `Member ${r.id}`, party: r.party || "", district: r.district || "", role: r.role || "", kind: r.kind === 1 ? "primary" : "co" });
    return out;
  };
  const sessionsList = () => db.prepare("SELECT session_id id, name, year_start, year_end, special, dataset_date date, bills FROM ls_session ORDER BY year_start DESC, special, session_id DESC").all();
  const rowOf = (b, sp) => ({ id: b.id, number: b.number, title: b.descr || b.title, status: b.status, statusText: STATUS[b.status] || "", statusDate: b.status_date || "", committee: b.committee || "", lastAction: b.last_action || "", lastActionDate: b.last_action_date || "", followed: !!b.followed, votes: b.rolls || 0,
    sponsors: (sp || []).filter((x) => x.kind === "primary").map((x) => ({ id: x.id, name: x.name, party: x.party })), cosponsors: (sp || []).filter((x) => x.kind !== "primary").length, listed: b.hash === "list" });
  const BILLS = `SELECT b.bill_id id, b.session_id, b.number, b.title, b.descr, b.status, b.status_date, b.committee, b.last_action, b.last_action_date, b.hash, (SELECT COUNT(*) FROM ls_roll r WHERE r.bill_id = b.bill_id) rolls, f.bill_id IS NOT NULL followed
    FROM ls_bill b LEFT JOIN ls_follow f ON f.bill_id = b.bill_id`;

  function trackerStatus() {
    const s = live();
    return { key: !!key(), live: s ? { id: s.id, name: s.name } : null, daily: { on: settingGet("billDaily") !== "off", at: Number(settingGet("billDailyAt")) || null, running: daily.running, added: daily.added, moved: daily.moved, error: daily.error || scan.fault()?.why || null },
      weekly: { checkedAt: scan.listed()?.at || null, next: scan.next(), loading: load.running ? load.session : null }, used: scan.used(), cap: scan.cap, following: db.prepare("SELECT COUNT(*) n FROM ls_follow").get().n };
  }
  // the session's bills, newest step first: found by number, words, sponsor or committee
  app.get("/api/tn/bills", (req, res) => {
    const sessions = sessionsList();
    if (!sessions.length) return res.json({ sessions, rows: [], total: 0, status: trackerStatus() });
    const session = sessions.find((x) => x.id === Number(req.query.session))?.id || (live() || sessions[0]).id;
    const words = qstr(req.query.q).toUpperCase().split(/\s+/).filter(Boolean), sponsor = Number(req.query.sponsor) || 0, committee = qstr(req.query.committee), only = req.query.followed === "1";
    const where = ["b.session_id = ?"], args = [session];
    if (sponsor) { where.push("EXISTS (SELECT 1 FROM ls_sponsor s WHERE s.bill_id = b.bill_id AND s.people_id = ?)"); args.push(sponsor); }
    if (committee) { where.push("b.committee = ?"); args.push(committee); }
    if (only) where.push("f.bill_id IS NOT NULL");
    let rows = db.prepare(`${BILLS} WHERE ${where.join(" AND ")}`).all(...args);
    const asNumber = /^[A-Za-z]{2,4}\s*0*\d+$/.test(qstr(req.query.q).trim()) ? billNo(req.query.q) : ""; // "hb 114" is one bill, not every bill with 114 in it
    if (asNumber) rows = rows.filter((r) => billNo(r.number) === asNumber);
    else if (words.length) rows = rows.filter((r) => words.every((w) => billNo(r.number) === billNo(w) || `${r.number} ${r.title} ${r.descr} ${r.committee || ""}`.toUpperCase().includes(w)));
    const by = req.query.sort === "number" ? (a, b) => a.number.localeCompare(b.number, "en", { numeric: true }) : (a, b) => (b.last_action_date || b.status_date || "").localeCompare(a.last_action_date || a.status_date || "") || a.number.localeCompare(b.number, "en", { numeric: true });
    rows.sort(by);
    const off = Math.max(0, Number(req.query.offset) || 0), page = rows.slice(off, off + 50), sp = sponsorsOf(page.map((r) => r.id));
    const committees = db.prepare("SELECT committee name, COUNT(*) n FROM ls_bill WHERE session_id = ? AND COALESCE(committee, '') != '' GROUP BY committee ORDER BY committee").all(session);
    return res.json({ sessions, session, total: rows.length, offset: off, rows: page.map((r) => rowOf(r, sp.get(r.id))), committees, sponsor: sponsor ? { id: sponsor, name: db.prepare("SELECT name FROM ls_person WHERE people_id = ?").get(sponsor)?.name || "" } : null, status: trackerStatus() });
  });
  // the bills the reader follows, with the steps found since each was last looked at
  function following() {
    const rows = db.prepare(`${BILLS} JOIN ls_session s ON s.session_id = b.session_id WHERE f.bill_id IS NOT NULL ORDER BY COALESCE(b.last_action_date, b.status_date) DESC`).all(), sp = sponsorsOf(rows.map((r) => r.id));
    const marks = new Map(db.prepare("SELECT bill_id id, added_at, seen_at FROM ls_follow").all().map((r) => [r.id, r]));
    const moves = db.prepare("SELECT date, chamber, action, found_at foundAt FROM ls_move WHERE bill_id = ? AND fresh = 1 AND found_at > ? ORDER BY date DESC, id DESC LIMIT 12");
    const session = db.prepare("SELECT name FROM ls_session WHERE session_id = ?");
    return rows.map((r) => ({ ...rowOf(r, sp.get(r.id)), session: session.get(r.session_id)?.name || "", addedAt: marks.get(r.id)?.added_at || null, moves: moves.all(r.id, marks.get(r.id)?.seen_at || 0) }));
  }
  app.get("/api/tn/bills/following", (_req, res) => res.json({ rows: following(), status: trackerStatus() }));
  app.post("/api/tn/bills/seen", (_req, res) => { db.prepare("UPDATE ls_follow SET seen_at = ?").run(now()); res.json({ ok: true }); });
  app.post("/api/tn/bills/follow", async (req, res) => {
    const b = db.prepare("SELECT * FROM ls_bill WHERE bill_id = ?").get(Number(req.body?.id) || 0), on = req.body?.on !== false;
    if (!b) return fail(res, 404, "That bill is not on file.");
    if (!on) { tx(() => { db.prepare("DELETE FROM ls_follow WHERE bill_id = ?").run(b.bill_id); db.prepare("DELETE FROM ls_move WHERE bill_id = ?").run(b.bill_id); }); return res.json({ following: false }); }
    const steps = await stepsFor(b);
    tx(() => {
      db.prepare("INSERT OR IGNORE INTO ls_follow (bill_id, added_at, seen_at) VALUES (?, ?, ?)").run(b.bill_id, now(), now());
      if (!b.history) db.prepare("UPDATE ls_bill SET history = ? WHERE bill_id = ?").run(JSON.stringify(steps), b.bill_id);
      noteMoves(b.bill_id, b.number, steps, true); // what it has done so far is where it stands, not news
    });
    return res.json({ following: true });
  });
  app.post("/api/tn/bills/check", async (_req, res) => {
    if (!key()) return fail(res, 409, "Put a LegiScan key in .env as LEGISCAN_API_KEY, then restart the app.");
    const r = await check({ force: true });
    return res.json({ ...(r || { added: 0, moved: 0, asked: 0, waited: true }), status: trackerStatus() });
  });
  app.post("/api/tn/bills/daily", (req, res) => { settingSet("billDaily", req.body?.on === false ? "off" : ""); res.json(trackerStatus()); });

  // who funds a set of members: the gifts to their own state accounts since `from`, by donor
  async function fundersOf(people, from) {
    const ix = names.handle(), m = members();
    if (!ix) return null;
    const lob = await lobbyIndex().catch(() => ({ employers: new Map(), people: new Map() })), employers = new Map([...(lob.employers?.values() || [])].map((e) => [orgKey(e.name), e]));
    const q = ix.prepare("SELECT date, amount, dk, name, okey, self, employer FROM gift WHERE rid = ? AND date >= ?"), donors = new Map(), per = new Map();
    for (const id of people) {
      const mine = { raised: 0, gifts: 0, top: new Map() };
      for (const rid of m.accounts.get(id) || []) for (const g of q.all(rid, from)) {
        const k = g.self ? `O|${g.okey || g.name}` : g.dk;
        const d = donors.get(k) || donors.set(k, { name: tidy(g.name), dk: g.dk, self: Boolean(g.self), employer: g.employer || "", okey: g.okey || "", total: 0, gifts: 0, to: new Set(), last: "" }).get(k);
        d.total += g.amount; d.gifts++; d.to.add(id); if (g.date > d.last) d.last = g.date;
        mine.raised += g.amount; mine.gifts++; mine.top.set(k, (mine.top.get(k) || 0) + g.amount);
      }
      per.set(id, mine);
    }
    const list = [...donors.entries()].map(([k, { to, ...d }]) => {
      const e = d.okey ? employers.get(d.okey) : null, pay = d.okey ? paid.payeeOf(d.okey) : null, person = d.self ? null : parseDonorName(d.name);
      // a donor with a registered lobbyist's first and last name: the name alone, so only "possible"
      const same = person?.person ? (lob.people?.get(`${plain(person.last)}|${plain(person.given).split(" ")[0]}`) || []) : [];
      return { k, ...d, total: round(d.total), to: to.size, lobbies: e ? { id: e.id, name: e.name } : null, lobbyist: same.length === 1 ? { id: same[0].id, name: same[0].name, possible: true } : null, paid: pay && !pay.public ? { key: pay.key, name: pay.name } : null };
    }).sort((a, b) => b.total - a.total);
    return { list, per, year: lob.year || "" };
  }
  app.get("/api/tn/bills/bill", async (req, res) => {
    const b = db.prepare("SELECT b.*, s.name session_name, s.year_start FROM ls_bill b JOIN ls_session s ON s.session_id = b.session_id WHERE bill_id = ?").get(Number(req.query.id) || 0);
    if (!b) return fail(res, 404, "That bill is not on file.");
    const steps = await stepsFor(b), sp = sponsorsOf([b.bill_id]).get(b.bill_id) || [], m = members(), who = req.query.who === "all" ? sp : sp.filter((x) => x.kind === "primary");
    const from = `${Number(b.year_start) - 2}-01-01`; // the two years before the session opened, and the session itself
    const f = names.handle() ? await fundersOf(who.map((x) => x.id), from) : null;
    const entity = db.prepare("SELECT name FROM tn_entity WHERE tn_id = ? ORDER BY year DESC LIMIT 1");
    const sameAs = JSON.parse(b.same_as || "[]").map((n) => ({ number: n, id: db.prepare("SELECT bill_id id FROM ls_bill WHERE session_id = ? AND number = ?").get(b.session_id, n)?.id || null }));
    const mark = db.prepare("SELECT added_at, seen_at FROM ls_follow WHERE bill_id = ?").get(b.bill_id);
    return res.json({ id: b.bill_id, number: b.number, title: b.title, descr: b.descr, status: b.status, statusText: STATUS[b.status] || "", statusDate: b.status_date, committee: b.committee || "", lastAction: b.last_action || "", lastActionDate: b.last_action_date || "",
      url: b.url, stateLink: b.state_link, session: b.session_name, subjects: JSON.parse(b.subjects || "[]"), same: sameAs, followed: !!mark, listed: b.hash === "list",
      sponsors: sp.map((x) => { const rids = m.accounts.get(x.id) || [], mine = f?.per.get(x.id); return { ...x, accounts: rids, candidate: rids.length ? entity.get(rids[0])?.name || "" : "", raised: mine ? round(mine.raised) : null, gifts: mine?.gifts ?? null, top: mine ? [...mine.top].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([k, v]) => ({ name: f.list.find((d) => d.k === k)?.name || "", total: round(v) })) : [] }; }),
      funders: f ? f.list.slice(0, 60).map(({ k, ...d }) => d) : null, funderCount: f?.list.length || 0, fundersFrom: from, fundersOf: who.length, lobbyYear: f?.year || "", indexReady: !!names.handle(),
      history: steps.h.map(([date, chamber, action, major]) => ({ date, chamber, action, major: !!major })), referrals: steps.r.map(([date, chamber, name]) => ({ date, chamber, name })),
      rolls: db.prepare("SELECT roll_id id, date, chamber, descr, yea, nay, passed FROM ls_roll WHERE bill_id = ? ORDER BY date, roll_id").all(b.bill_id),
      moves: mark ? db.prepare("SELECT date, chamber, action, found_at foundAt FROM ls_move WHERE bill_id = ? AND fresh = 1 ORDER BY date DESC, id DESC LIMIT 30").all(b.bill_id) : [] });
  });
  // for the weekly brief and for questions: followed bills' moves since a time, and a bill by its number
  const movesSince = (t) => db.prepare("SELECT m.bill_id id, b.number, COALESCE(NULLIF(b.descr, ''), b.title) title, m.date, m.chamber, m.action FROM ls_move m JOIN ls_bill b ON b.bill_id = m.bill_id WHERE m.fresh = 1 AND m.found_at > ? ORDER BY b.number, m.date, m.id").all(Number(t) || 0);
  const newBillsSince = (t) => { const s = live(); return s ? db.prepare("SELECT COUNT(*) n FROM ls_bill WHERE session_id = ? AND status_date >= ?").get(s.id, new Date(Number(t) || 0).toISOString().slice(0, 10)).n : 0; };
  function billByNumber(number, session = 0) {
    const want = billNo(number), sid = Number(session) || (live() || sessionsList()[0] || {}).id;
    for (const id of [sid, ...sessionsList().map((x) => x.id)]) { const b = db.prepare(`${BILLS} WHERE b.session_id = ?`).all(id).find((r) => billNo(r.number) === want); if (b) return { ...rowOf(b, sponsorsOf([b.id]).get(b.id)), session: sessionsList().find((x) => x.id === id)?.name || "" }; }
    return null;
  }

  return { check, following, movesSince, newBillsSince, billByNumber, trackerStatus, sync, store, status, members, sweep, giftsToMembers, votesOf, memberOf: (rid) => (db.prepare("SELECT 1 FROM ls_person LIMIT 1").get() ? members().owner.get(String(rid)) || null : null) };
}
