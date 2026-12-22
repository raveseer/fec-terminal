// Every Tennessee bill and roll call, and the gifts the voting members received around each vote.
//
// Bills, votes and members come from LegiScan's dataset files: one ZIP per session with every bill, roll
// call and member as JSON, remade each Sunday (LegiScan API manual; CC BY 4.0). A free key is needed,
// LEGISCAN_API_KEY; legiscan.js holds the rules for using it. The General Assembly's own site asks
// automated tools to stay off it (robots.txt), so it is not read in bulk. A full load is one request per
// session, and each week's check is one, plus one for each session whose file changed.
//
// Gifts are those to the members' own state accounts, from the name index. What is shown is who gave,
// when, and how the member voted. With every bill included most gifts are near some vote, so nearness
// alone means little; the pages say so and nothing is scored.
import { entries, read } from "./xlsx.js";
import { parseDonorName } from "./identity.js";
import { orgKey, tidy } from "./paid.js";
import { createLegiScan, LIMIT } from "./legiscan.js";

const DAY = 86_400_000;
const dayOf = (iso) => Math.floor(Date.parse(iso) / DAY), isoOf = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const YEA = 1, NAY = 2;
const LOADER = "2"; // raise it when store() changes, and the files on disk are read again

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

export function registerBills(app, { db, names, paid, lobbyIndex = async () => ({ employers: new Map() }), settingGet, settingSet, dir, fetcher, now = Date.now, gap, key = () => (process.env.LEGISCAN_API_KEY || "").trim(), background = true }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ls_session (session_id INTEGER PRIMARY KEY, name TEXT, year_start INTEGER, year_end INTEGER, special INTEGER, hash TEXT, dataset_date TEXT, loaded_at INTEGER, bills INTEGER, rolls INTEGER);
    CREATE TABLE IF NOT EXISTS ls_person (people_id INTEGER PRIMARY KEY, name TEXT, first TEXT, middle TEXT, last TEXT, nickname TEXT, party TEXT, role TEXT, district TEXT);
    CREATE TABLE IF NOT EXISTS ls_bill (bill_id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, number TEXT, title TEXT, descr TEXT, status INTEGER, status_date TEXT, url TEXT, state_link TEXT, subjects TEXT, same_as TEXT);
    CREATE INDEX IF NOT EXISTS idx_ls_bill_session ON ls_bill(session_id);
    CREATE TABLE IF NOT EXISTS ls_roll (roll_id INTEGER PRIMARY KEY, bill_id INTEGER NOT NULL, session_id INTEGER NOT NULL, date TEXT, chamber TEXT, descr TEXT, yea INTEGER, nay INTEGER, nv INTEGER, absent INTEGER, passed INTEGER, floor INTEGER, votes BLOB);
    CREATE INDEX IF NOT EXISTS idx_ls_roll_bill ON ls_roll(bill_id);
    CREATE INDEX IF NOT EXISTS idx_ls_roll_floor ON ls_roll(session_id, floor);`);
  try { db.exec("ALTER TABLE ls_person ADD COLUMN year INTEGER"); } catch { /* already there */ }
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
  async function store(session, zip) {
    const files = [...entries(zip)].filter(([n]) => /\.json$/i.test(n)), seen = new Set(), voted = new Set();
    let bills = 0, rolls = 0;
    load.total = files.length; load.done = 0;
    for (let i = 0; i < files.length; i += 250) {
      tx(() => {
        for (const [, e] of files.slice(i, i + 250)) {
          const d = JSON.parse(read(zip, e));
          if (d.bill) {
            const b = d.bill;
            put("bill", "INSERT OR REPLACE INTO ls_bill VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(b.bill_id, session.session_id, b.bill_number, b.title || "", b.description || "", Number(b.status) || 0, b.status_date || "", b.url || "", b.state_link || "",
              JSON.stringify((b.subjects || []).map((s) => s.subject_name)), JSON.stringify((b.sasts || []).filter((s) => [1, 5].includes(Number(s.type_id))).map((s) => s.sast_bill_number)));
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
      for (const r of db.prepare("SELECT bill_id id FROM ls_bill WHERE session_id = ?").all(session.session_id)) if (!seen.has(r.id)) { db.prepare("DELETE FROM ls_roll WHERE bill_id = ?").run(r.id); db.prepare("DELETE FROM ls_bill WHERE bill_id = ?").run(r.id); }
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
  return { sync, store, status, members, sweep, giftsToMembers, votesOf, memberOf: (rid) => (db.prepare("SELECT 1 FROM ls_person LIMIT 1").get() ? members().owner.get(String(rid)) || null : null) };
}
