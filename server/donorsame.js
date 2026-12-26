// Other spellings of one donor.
// A stored donor is "NAME|STATE", so one person who gives with a middle initial, with a title, or from a
// second address is several donors. For the donor that is open this lists the others that share the surname
// and the first name, says for each why it may or may not be the same person, and keeps the reader's own
// decisions (table donor_same). The app joins nothing by itself: a spelling is added to a donor's page only
// after the reader says it is the same person, and "not the same" keeps it from being offered again as likely.
// Only what the campaign reports themselves print is weighed: the name, the city and state, the ZIP code
// (compared, never shown) and the employer.
import { parseDonorName } from "./identity.js";

const NICK = [["WILLIAM", "BILL", "BILLY", "WILL"], ["ROBERT", "BOB", "BOBBY", "ROB"], ["JAMES", "JIM", "JIMMY"], ["JOHN", "JACK", "JOHNNY"], ["RICHARD", "DICK", "RICK", "RICH"], ["CHARLES", "CHUCK", "CHARLIE"],
  ["THOMAS", "TOM", "TOMMY"], ["MICHAEL", "MIKE"], ["JOSEPH", "JOE"], ["EDWARD", "ED", "EDDIE"], ["DANIEL", "DAN", "DANNY"], ["DAVID", "DAVE"], ["STEPHEN", "STEVEN", "STEVE"], ["KENNETH", "KEN", "KENNY"],
  ["RONALD", "RON"], ["DONALD", "DON"], ["LAWRENCE", "LARRY"], ["GREGORY", "GREG"], ["TIMOTHY", "TIM"], ["PATRICK", "PAT"], ["PATRICIA", "PAT", "PATTY", "TRICIA"], ["ELIZABETH", "BETH", "LIZ", "BETSY"],
  ["KATHERINE", "CATHERINE", "KATHRYN", "KATHY", "CATHY", "KATE", "KATIE"], ["MARGARET", "PEGGY", "MEG", "MAGGIE"], ["SUSAN", "SUE", "SUZY"], ["DEBORAH", "DEBRA", "DEB", "DEBBIE"], ["CHRISTOPHER", "CHRIS"],
  ["ANTHONY", "TONY"], ["ANDREW", "ANDY", "DREW"], ["MATTHEW", "MATT"], ["BENJAMIN", "BEN"], ["SAMUEL", "SAM"], ["ALEXANDER", "ALEX"], ["NICHOLAS", "NICK"], ["JEFFREY", "JEFF"], ["FREDERICK", "FRED"], ["ALBERT", "AL"]];
const sameGiven = (a, b) => a === b || NICK.some((g) => g.includes(a) && g.includes(b));
// an employer line that says nothing about who someone works for
const NO_EMPLOYER = /^(|N\/?A|NONE|NOT EMPLOYED|UNEMPLOYED|RETIRED|SELF|SELF[- ]?EMPLOYED|HOMEMAKER|STUDENT|INFORMATION REQUESTED.*|REQUESTED|BEST EFFORTS?|REFUSED|UNKNOWN|NOT PROVIDED|DISABLED)$/;
const employerKey = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\b(INC|LLC|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP|PLLC|PC|THE)\b/g, " ").replace(/\s+/g, " ").trim();
// two letters apart at most, for a name of some length: "LAKESIDE BILDERS" is "LAKESIDE BUILDERS" mistyped
function nearly(a, b, most = 2, least = 8) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < least || Math.abs(a.length - b.length) > most) return false;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let prev = row[0]; row[0] = i; for (let j = 1; j <= b.length; j++) { const keep = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = keep; } }
  return row[b.length] <= most;
}

// words a person's name does not hold: a name written without a comma that has one is an organization
const ORG_WORD = /^(PAC|INC|LLC|LLP|CORP|CO|COMPANY|COMMITTEE|FUND|ASSOCIATION|ASSN|BANK|GROUP|PARTY|FOR|OF|THE|AND|CLUB|UNION|COUNCIL|FRIENDS|CITIZENS|AMERICA|AMERICAN|TENNESSEE|COUNTY|POLITICAL|ACTION|HEALTH|SERVICES|PARTNERS|HOLDINGS|ENTERPRISES|TRUST|FOUNDATION|LEAGUE|ALLIANCE|COALITION|SOCIETY|INSTITUTE|NATIONAL|USA|US)$/;
// a donor's name as a person: "RIVERS, DANA M. MRS." or, written the other way round, "DANA RIVERS"
export function personOf(name) {
  const p = parseDonorName(name);
  if (p.person) { const g = p.given.split(" "); return { last: p.last, first: g[0], middle: g.slice(1).join(" "), suffix: p.suffix }; }
  const w = String(name || "").toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter(Boolean);
  if (String(name || "").includes(",") || w.length < 2 || w.length > 3 || w.some((x) => ORG_WORD.test(x))) return null;
  return { last: w[w.length - 1], first: w[0], middle: w.slice(1, -1).join(" "), suffix: "" };
}

// Is `b` the same person as `a`? Each is { name, state, cities: [], zips: [], employers: [] }.
// → null when the names cannot be one person's; otherwise { level: "likely" | "possible" | "unlikely", why: [], against: [] }
export function weighSpelling(a, b) {
  const pa = personOf(a.name), pb = personOf(b.name);
  if (!pa || !pb || pa.last !== pb.last) return null;
  const initial = (x, y) => x.length === 1 && y.startsWith(x), oneInitial = initial(pa.first, pb.first) || initial(pb.first, pa.first);
  const mistyped = !oneInitial && pa.first !== pb.first && !sameGiven(pa.first, pb.first) && nearly(pa.first, pb.first, 1, 4); // "DANNA" for "DANA"
  if (!sameGiven(pa.first, pb.first) && !oneInitial && !mistyped) return null;
  const why = [], against = [];
  if (pa.suffix && pb.suffix && pa.suffix !== pb.suffix) against.push(`one is ${pa.suffix} and the other ${pb.suffix}`);
  const ma = pa.middle[0] || "", mb = pb.middle[0] || "";
  if (ma && mb && ma !== mb) against.push("the middle initials differ");
  else if (ma && mb) why.push("same middle initial");
  if (oneInitial && pa.first !== pb.first) against.push("one gives only a first initial");
  else if (mistyped) against.push("the first names are a letter apart");
  else if (pa.first !== pb.first) why.push("a short form of the same first name");
  const zips = new Set(a.zips || []), sameZip = (b.zips || []).some((z) => z && zips.has(z));
  const ea = (a.employers || []).map(employerKey).filter((e) => !NO_EMPLOYER.test(e)), eb = (b.employers || []).map(employerKey).filter((e) => !NO_EMPLOYER.test(e));
  const sameJob = ea.some((x) => eb.includes(x)), nearJob = !sameJob && ea.some((x) => eb.some((y) => nearly(x, y)));
  const cities = new Set((a.cities || []).map((c) => `${c}|${a.state}`)), sameCity = (b.cities || []).some((c) => cities.has(`${c}|${b.state}`));
  const sameState = !!a.state && a.state === b.state;
  if (sameZip) why.push("same ZIP code");
  if (sameJob) why.push("same employer"); else if (nearJob) why.push("an employer written almost the same");
  if (sameCity) why.push("same city"); else if (sameState && !sameZip) why.push("same state");
  if (!sameState) against.push("another state");
  if (!sameJob && !nearJob && ea.length && eb.length) against.push("a different employer");
  const strong = sameZip || sameJob || nearJob, blocked = against.some((x) => /middle initials|one is /.test(x));
  const level = blocked ? "unlikely" : strong ? "likely" : sameCity ? "possible" : sameState && !against.includes("a different employer") ? "possible" : "unlikely";
  return { level, why, against };
}

// watch: the tracked-donor list ({ has, add, remove, list }), so that tracking follows a join: a spelling joined
// to a tracked donor is tracked with it from that moment (its earlier gifts are not "new"), and stops being
// tracked when it is separated again.
export function registerDonorSame(app, { db, watch = null, now = () => Date.now() }) {
  db.exec(`CREATE TABLE IF NOT EXISTS donor_same (a TEXT NOT NULL, b TEXT NOT NULL, decision TEXT NOT NULL, decided_at INTEGER NOT NULL, PRIMARY KEY (a, b))`);
  if (!db.prepare("PRAGMA table_info(donor_same)").all().some((c) => c.name === "auto")) db.exec("ALTER TABLE donor_same ADD COLUMN auto TEXT"); // the spellings this join began tracking
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const pair = (x, y) => (x < y ? [x, y] : [y, x]);
  const decisions = () => db.prepare("SELECT a, b, decision FROM donor_same").all();
  // every spelling the reader has joined to this one, directly or through another
  function joinedWith(key) {
    const links = decisions().filter((d) => d.decision === "same"), seen = new Set([key]), queue = [key];
    while (queue.length) { const k = queue.pop(); for (const d of links) { const o = d.a === k ? d.b : d.b === k ? d.a : null; if (o && !seen.has(o)) { seen.add(o); queue.push(o); } } }
    seen.delete(key);
    return [...seen].sort();
  }
  const decisionOf = (x, y) => { const [a, b] = pair(x, y); return db.prepare("SELECT decision FROM donor_same WHERE a = ? AND b = ?").get(a, b)?.decision || ""; };
  // "not the same" is said of people: it holds between every spelling joined to the one and every spelling joined to the other
  const keptApart = (x, y) => { const gx = [x, ...joinedWith(x)], gy = [y, ...joinedWith(y)]; return gx.some((a) => gy.some((b) => a !== b && decisionOf(a, b) === "different")); };

  // what the reports print about one stored donor
  function facts(key) {
    const t = db.prepare("SELECT MAX(donor_name) name, MAX(state) state, COUNT(*) gifts, COALESCE(SUM(amount), 0) total, MIN(date) first, MAX(date) last, SUM(source = 'fec') fed, SUM(source != 'fec') st FROM contributions WHERE donor_key = ? AND kind = 'contribution' AND COALESCE(memo, 0) = 0").get(key);
    if (!t?.gifts) return null;
    const list = (col, n) => db.prepare(`SELECT ${col} v, COUNT(*) n FROM contributions WHERE donor_key = ? AND kind = 'contribution' AND ${col} IS NOT NULL AND ${col} != '' GROUP BY 1 ORDER BY n DESC LIMIT ?`).all(key, n).map((r) => r.v);
    return { key, name: t.name || key.split("|")[0], state: t.state || key.split("|")[1] || "", gifts: t.gifts, total: Math.round(t.total * 100) / 100, first: t.first || "", last: t.last || "", federal: t.fed || 0, stateGifts: t.st || 0,
      employers: list("UPPER(employer)", 8), cities: list("UPPER(city)", 6), zips: list("substr(zip, 1, 5)", 12) };
  }
  // what the page shows of a spelling: the name, where, the employer and the gifts. The ZIP codes stay here.
  const shown = (f) => ({ key: f.key, name: f.name, state: f.state, city: f.cities[0] || "", employer: f.employers[0] || "", gifts: f.gifts, total: f.total, first: f.first, last: f.last, federal: f.federal, stateGifts: f.stateGifts });

  function variants(key) {
    const base = facts(key);
    if (!base) return null;
    const p = personOf(base.name);
    if (!p) return { donor: shown(base), person: false, joined: [], likely: [], possible: [], unlikely: [], local: null };
    // every stored donor whose key starts with the surname and the first letter of the first name, either way round
    const range = (lo) => db.prepare("SELECT DISTINCT donor_key k FROM contributions WHERE donor_key >= ? AND donor_key < ? AND kind = 'contribution' LIMIT 600").all(lo, `${lo}\uffff`).map((r) => r.k);
    const keys = [...new Set([...range(`${p.last} ${p.first[0]}`), ...range(`${p.first} ${p.last}`), ...range(`${p.first[0]} ${p.last}`)])].filter((k) => k !== key);
    const joined = new Set(joinedWith(key)), out = { joined: [], likely: [], possible: [], unlikely: [] };
    for (const k of keys.slice(0, 400)) {
      const f = facts(k), w = f && weighSpelling(base, f);
      if (!w) { if (f && joined.has(k)) out.joined.push({ ...shown(f), why: [], against: [], decision: "same" }); continue; }
      const decision = joined.has(k) ? "same" : keptApart(key, k) ? "different" : "";
      const row = { ...shown(f), why: w.why, against: w.against, decision };
      if (decision === "same") out.joined.push(row);
      else out[decision === "different" ? "unlikely" : w.level].push(row);
    }
    for (const k of joined) if (!out.joined.some((r) => r.key === k)) { const f = facts(k); if (f) out.joined.push({ ...shown(f), why: [], against: [], decision: "same" }); }
    const byMoney = (x, y) => y.total - x.total || x.key.localeCompare(y.key);
    for (const g of Object.values(out)) g.sort(byMoney);
    // county and city gifts listed under the name: a count only; the merge queue is where they are matched
    let local = null;
    if (has("local_item")) {
      const r = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(amount), 0) total, COUNT(DISTINCT filer_id) accounts FROM local_item WHERE kind IN ('contribution','inkind','loan') AND review != 'rejected' AND norm LIKE ? AND norm LIKE ?").get(`%${p.last}%`, `%${p.first}%`);
      if (r.n) local = { gifts: r.n, total: Math.round(r.total * 100) / 100, accounts: r.accounts };
    }
    return { donor: shown(base), person: true, ...out, local };
  }

  // ---- tracking follows a join ----
  const tracked = (k) => { try { return !!watch?.has(k); } catch { return false; } };
  // after two spellings are joined: every spelling of a tracked donor is tracked. → the keys this began tracking
  function trackGroup(key) {
    const group = [key, ...joinedWith(key)], began = [];
    if (!watch || !group.some(tracked)) return began;
    for (const k of group) if (!tracked(k)) { const f = facts(k); if (f) { watch.add({ donorKey: k, displayName: f.name, employer: f.employers[0] || "", state: f.state }); began.push(k); } }
    return began;
  }
  // after two spellings are separated: one that was tracked only because of the join, and is no longer joined to a tracked donor, is let go
  function untrackLeft(keys) {
    for (const k of keys) if (tracked(k) && !joinedWith(k).some(tracked)) { try { watch.remove(k); } catch { /* it stays tracked; the reader can untrack it */ } }
  }
  function decide(key, other, decision) {
    const [a, b] = pair(key, other), was = db.prepare("SELECT decision, auto FROM donor_same WHERE a = ? AND b = ?").get(a, b);
    const began = was?.decision === "same" && was.auto ? JSON.parse(was.auto) : [];
    // "the same" or no decision clears every "not the same" between the two people, however their spellings were paired
    if (decision !== "different") { const gx = [key, ...joinedWith(key)], gy = [other, ...joinedWith(other)]; for (const x of gx) for (const y of gy) if (x !== y && decisionOf(x, y) === "different") { const [p, q] = pair(x, y); db.prepare("DELETE FROM donor_same WHERE a = ? AND b = ?").run(p, q); } }
    if (decision) db.prepare("INSERT INTO donor_same (a, b, decision, decided_at, auto) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(a, b) DO UPDATE SET decision = excluded.decision, decided_at = excluded.decided_at, auto = NULL").run(a, b, decision, now());
    else db.prepare("DELETE FROM donor_same WHERE a = ? AND b = ?").run(a, b);
    if (decision === "same") { const now2 = trackGroup(key); if (now2.length) db.prepare("UPDATE donor_same SET auto = ? WHERE a = ? AND b = ?").run(JSON.stringify(now2), a, b); }
    else if (began.length) untrackLeft(began);
  }

  // one spelling taken out of the person it was joined to: every join that names it is undone
  function separate(key) {
    for (const d of decisions().filter((x) => x.decision === "same" && (x.a === key || x.b === key))) decide(d.a, d.b, "");
  }

  // ---- everything the reader has decided, and what waits, in one answer ----
  function joins() {
    const all = decisions(), names = new Map(), fact = (k) => names.get(k) || names.set(k, facts(k)).get(k), seen = new Set(), groups = [];
    for (const d of all.filter((x) => x.decision === "same")) for (const k of [d.a, d.b]) {
      if (seen.has(k)) continue;
      const keys = [k, ...joinedWith(k)]; keys.forEach((x) => seen.add(x));
      const list = keys.map(fact).filter(Boolean).sort((x, y) => y.total - x.total);
      if (list.length > 1) groups.push({ keys: list.map(shown), gifts: list.reduce((n, f) => n + f.gifts, 0), total: Math.round(list.reduce((n, f) => n + f.total, 0) * 100) / 100, tracked: list.some((f) => tracked(f.key)) });
    }
    // likely matches not decided yet, for the donors the reader tracks and the ones already joined
    let watched = []; try { watched = (watch?.list() || []).map((w) => w.donorKey); } catch { watched = []; }
    // (a person is one spelling or the several joined; a likely spelling is offered once a person, under the spelling with the most money)
    // Each spelling is offered once in all, to the person with the most money: two tracked spellings of one name
    // are one question ("is the smaller the same person as the larger?"), not two.
    const waiting = [], done = new Set(), offered = new Set();
    const starts = [...new Set([...watched, ...seen])].slice(0, 80).map(fact).filter(Boolean).sort((x, y) => y.total - x.total || x.key.localeCompare(y.key)).map((f) => f.key);
    for (const k of starts) {
      if (done.has(k) || offered.has(k)) continue;
      const group = [k, ...joinedWith(k)], main = group.map(fact).filter(Boolean).sort((x, y) => y.total - x.total)[0];
      for (const g of group) done.add(g);
      if (!main) continue;
      for (const g of group) for (const o of variants(g)?.likely || []) { if (group.includes(o.key) || offered.has(o.key) || keptApart(main.key, o.key)) continue; offered.add(o.key); waiting.push({ key: main.key, name: main.name, state: main.state, other: o }); }
    }
    const apart = all.filter((x) => x.decision === "different").map((d) => ({ a: fact(d.a) ? shown(fact(d.a)) : { key: d.a, name: d.a.split("|")[0], state: d.a.split("|")[1] || "" }, b: fact(d.b) ? shown(fact(d.b)) : { key: d.b, name: d.b.split("|")[0], state: d.b.split("|")[1] || "" } }));
    groups.sort((x, y) => y.total - x.total); waiting.sort((x, y) => y.other.total - x.other.total);
    return { groups, waiting: waiting.slice(0, 60), apart };
  }
  app.get("/api/donors/joins", (_req, res) => res.json(joins()));

  app.get("/api/donors/variants", (req, res) => {
    const key = String(req.query.key || "").trim(), v = key ? variants(key) : null;
    if (!v) return res.status(404).json({ error: { message: "No stored contributions for that donor." } });
    return res.json(v);
  });
  // The reader's own decision about two spellings: the same person, not the same, or no decision.
  app.post("/api/donors/same", (req, res) => {
    // `other` is one spelling; `others` is several decided at once ("these are all the same person")
    const key = String(req.body?.key || "").trim(), decision = String(req.body?.decision || "");
    const others = [...new Set((Array.isArray(req.body?.others) ? req.body.others : [req.body?.other]).map((o) => String(o || "").trim()).filter(Boolean))].slice(0, 40);
    if (decision !== "separate" && (!key || !others.length || others.includes(key))) return res.status(400).json({ error: { message: "Name two different donors." } });
    if (decision === "separate" && key) { separate(key); return res.json({ ok: true, ...(variants(key) || {}), all: joins() }); } // this spelling, out of every join
    if (!["same", "different", ""].includes(decision)) return res.status(400).json({ error: { message: "Say same, different, or nothing." } });
    if (!facts(key) || others.some((o) => !facts(o))) return res.status(404).json({ error: { message: "One of those donors has no stored contributions." } });
    for (const other of others) decide(key, other, decision);
    return res.json({ ok: true, ...variants(key), all: joins() });
  });
  return { variants, joinedWith, facts, joins, separate, groupOf: (key) => [key, ...joinedWith(key)] };
}
