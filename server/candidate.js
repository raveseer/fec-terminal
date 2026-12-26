// Candidate workspace — everything about one Tennessee candidate, across both systems:
//   /api/tn/candidate/find        which federal committees and state accounts belong to a name
//   /api/tn/candidate/pull        background pull of a committee's itemized receipts from the FEC API
//   /api/tn/candidate/donors      merged donor list (FEC ledger + TREF filed reports), identities merged
//   /api/tn/candidate/geo         where the money comes from: state, Tennessee county, ZIP, city
//   /api/tn/candidate/employers   donors' employers joined to federal awards performed in Tennessee
//   /api/tn/candidate/spending    where the money goes (state vendors, federal payees) + outside spending
//   /api/tn/place                 the reverse view: who gives from a ZIP / county / city, and to whom
//   /api/tn/ie                    state-level independent expenditures by race
// Registered from index.js, which hands in the shared gateways.

import { searchCandidatesPacs } from "./tn.js";
import { cached, usa, currentFY, TN_COUNTIES } from "./tnx.js";
import { mergeDonorGroups, parseDonorName } from "./identity.js";
import { isOrgName } from "./paid.js";
import { cycleOf } from "./flows.js";
import { placeAsked, zipsOf, readZipCounties, OUTSIDE } from "./zipplace.js";
import { isCycle, periodOf, localCycleOf, giftCycleSql } from "./rollup.js";
import { parseLocal, nameKey, compatible, weigh, isPlaceholder } from "./merge.js";
import { wordsOf, parseQuery, matches as wordsMatch } from "./names.js";
import { probeGet, probeSet, settingGet, settingSet, rawDb,
         contribRecipientDonorGroups, contribRecipientRowCount, contribExistingCount, contribPlace,
         contribRemoveReplaced, contribOwnRowsSince,
         contribTransfersIn, contribCycles, fecCandidatesTN, fecCommitteesOf,
         fecCommitteeGet, fecCandidateGet, fecCommitteeByName, tnEntityUpsertMany, tnEntitySearch } from "./db.js";

const DAY = 86_400_000;
const qstr = (v, d = "") => (typeof v === "string" ? v : d);
const CONDUIT_RE = /^(WINRED|ACTBLUE|ACT BLUE|WINRED TECHNICAL|DEMOCRACY ENGINE|ANEDOT)\b/;
const CUR_CYCLE = (() => { const y = new Date().getFullYear(); return y % 2 ? y + 1 : y; })();
const tokensOf = (q) => String(q || "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length >= 2);
const hasAll = (name, toks) => { const n = String(name || "").toUpperCase(); return toks.every((t) => n.includes(t)); };
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GENERIC_EMPLOYER = /^(\(BLANK\)|SELF-EMPLOYED|NOT EMPLOYED|RETIRED|HOMEMAKER|STUDENT|NONE|N A|NA|INFORMATION REQUESTED.*|REQUESTED|UNKNOWN|ENTREPRENEUR|SELF|DISABLED)$/;

export function registerCandidate(app, { fecFetch, moneySearchAll, wantsRefresh, TTL, normalizeDonorKey, normDate, ingestScheduleA,
  tnLedgerData, parseTnContributor, normalizeEmployerName, lobbyIndex, db = () => null, merge = null, names = null, paid = null, bills = null, rollup = null }) {
  const fail = (res, code, message) => res.status(code).json({ error: { message } });

  // =====================================================================================
  //  Find: accounts behind a name
  // =====================================================================================
  const ROLE = { P: "principal", A: "authorized", J: "joint fundraising", D: "leadership PAC" };
  async function affiliatedCommittees(cand) {
    const out = new Map();
    const add = (id, name, role, cycles) => { if (id && !out.has(id)) out.set(id, { id, name, role, cycles: (cycles || []).map(String) }); };
    for (const pc of cand.principal_committees || []) add(pc.committee_id, pc.name, "principal", pc.cycles);
    try { // every committee the FEC links to the candidacy: authorized + joint fundraising
      const d = await fecFetch(`candidate/${cand.candidate_id}/committees/`, { per_page: "50" });
      for (const c of d.results || []) add(c.committee_id, c.name, ROLE[c.designation] || c.designation_full || "linked", c.cycles);
    } catch { /* principal committees still listed */ }
    try { // leadership PACs sponsored by the candidate
      const d = await fecFetch("committees/", { sponsor_candidate_id: cand.candidate_id, per_page: "20" });
      for (const c of d.results || []) add(c.committee_id, c.name, "leadership PAC", c.cycles);
    } catch { /* optional */ }
    // Joint fundraising committees are often NOT linked to the candidate record (they list several
    // candidates). Catch them from the money: committees that transferred into the principal
    // committee and are named for the candidate or as a victory fund.
    for (const c of transfersIn([...out.values()], cand.name)) add(c.id, c.name, c.role, []);
    return [...out.values()];
  }
  function transfersIn(committees, name) {
    const pccs = committees.filter((c) => c.role === "principal").map((c) => c.id), surname = String(name || "").split(",")[0].trim().toUpperCase(), out = [];
    if (!pccs.length || !surname) return out;
    for (const g of contribTransfersIn(pccs, surname)) {
      const nm = String(g.name || "").toUpperCase(), c = fecCommitteeByName(g.name);
      if (c && (c.designation === "J" || nm.includes(surname))) out.push({ id: c.cmteId, name: c.name, role: c.designation === "J" ? "joint fundraising, transfers in" : "transfers in" });
    }
    return out;
  }
  // The same, from what is stored: what the FEC said the last time it was asked about this candidate,
  // or else the committees in the bulk files that name the candidate.
  const PARTY = { REP: "REPUBLICAN PARTY", DEM: "DEMOCRATIC PARTY", IND: "INDEPENDENT", LIB: "LIBERTARIAN PARTY", GRE: "GREEN PARTY" };
  const askedKey = (candId) => `fec:candfind:${candId}`;
  function storedCandidate(c) {
    const asked = probeGet(askedKey(c.candId));
    if (asked?.payload?.committees) return { ...asked.payload, checkedAt: asked.checkedAt };
    const list = fecCommitteesOf(c.candId).map((x) => ({ id: x.cmteId, name: x.name, role: ROLE[x.designation] || "linked", cycles: x.lastCycle ? [String(x.lastCycle)] : [] }));
    if (c.pcc && !list.some((x) => x.id === c.pcc)) list.unshift({ id: c.pcc, name: fecCommitteeGet(c.pcc)?.name || c.pcc, role: "principal", cycles: [] });
    for (const t of transfersIn(list, c.name)) if (!list.some((x) => x.id === t.id)) list.push({ ...t, cycles: [] });
    const cycles = [...new Set([...contribCycles(list.filter((x) => x.role === "principal").map((x) => x.id)), String(c.lastCycle || "")])].filter(Boolean).sort().reverse();
    return { candId: c.candId, name: c.name, party: PARTY[c.party] || c.party || "", office: c.office, district: c.office === "H" ? String(c.district || "").padStart(2, "0") : "",
      cycles, incumbent: { I: "Incumbent", C: "Challenger", O: "Open seat" }[c.ic] || "", active: c.status === "C", committees: list, checkedAt: null };
  }
  const stateAccounts = (rows) => {
    const byId = new Map();
    for (const r of rows) {
      const g = byId.get(r.tnId) || { tnId: r.tnId, name: r.name, kind: r.kind, party: r.party || "", office: r.office || "", district: r.district || "", years: [] };
      if (r.year && !g.years.includes(r.year)) g.years.push(r.year);
      byId.set(r.tnId, g);
    }
    return [...byId.values()].map((g) => ({ ...g, years: g.years.sort().reverse() })).sort((a, b) => (b.years[0] || "").localeCompare(a.years[0] || ""));
  };

  // County and city accounts that could be this candidate's: every word typed, or the same first and
  // last name as the federal or state candidate found. A name is all there is to go on, so the page
  // offers them and the user says whether it is the same person.
  function localAccounts(q, people, cycle = "") {
    const d = db();
    if (!d) return [];
    try {
      const rows = (ids) => d.prepare(`SELECT f.filer_id filerId, f.display name, f.first, f.last, f.committee, f.office, f.county, f.status,
          (SELECT COALESCE(SUM(amount), 0) FROM local_item i WHERE i.filer_id = f.filer_id AND i.kind IN ('contribution','inkind') AND i.review IN ('ok','approved','edited')) raised,
          (SELECT COUNT(*) FROM local_doc x WHERE x.filer_id = f.filer_id AND x.kind IN ('cfd','interim') AND x.efiled = 0 AND x.extract_status != 'done') unread FROM local_filer f WHERE f.filer_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids));
      const p = parseQuery(q), known = people.map(parseDonorName).filter((x) => x.person);
      const hit = (f) => (p.words.length && wordsMatch(wordsOf([f.name, f.first, f.last, f.committee]), p))
        || known.some((k) => String(f.last || "").toUpperCase().trim() === k.last && String(f.first || "").toUpperCase().trim().split(" ")[0] === k.first);
      const ids = d.prepare("SELECT filer_id id, display name, first, last, committee FROM local_filer").all().filter(hit).slice(0, 40).map((f) => f.id);
      // raised: the stored figure for the app's period (server/rollup.js), or every year added up while the index is being built
      const rolls = ids.length ? rollup?.many("local", ids, cycle) : null;
      return ids.length ? rows(ids).map(({ first, last, committee, ...f }) => ({ ...f, raised: round2(rolls ? rolls.get(f.filerId)?.itemizedIn : f.raised) })).sort((a, b) => b.raised - a.raised).slice(0, 12) : [];
    } catch { return []; }
  }

  // where to start: the state campaigns with the most money listed by name in the app's period
  app.get("/api/tn/candidate/top", (req, res) => {
    const cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "", stored = rollup?.top(cycle, 12);
    if (stored) return res.json({ period: periodOf(cycle), rows: stored.map((e) => ({ tnId: e.id, name: e.name, office: e.office, district: e.district, party: e.party, total: e.total })) });
    res.json({ period: periodOf(""), rows: (names?.top("state", 12, (e) => e.kind === "candidate" && e.total > 0) || []).map((e) => ({ tnId: e.key, name: e.name, office: e.office, district: e.district, party: e.party, total: e.total })) });
  });
  // One federal candidate's committees as stored here (the FEC's bulk files), for a page opened by the
  // candidate's id alone: a name in a race's results, or a candidate a list shows without a committee.
  // Nothing is asked of the FEC.
  app.get("/api/tn/candidate/committees", (req, res) => {
    const id = qstr(req.query.cand).trim().toUpperCase();
    if (!/^[HSP][0-9A-Z]{8}$/.test(id)) return fail(res, 400, "That is not an FEC candidate id.");
    const c = fecCandidateGet(id);
    const list = fecCommitteesOf(id).map((x) => ({ id: x.cmteId, name: x.name, role: ROLE[x.designation] || "linked", cycles: x.lastCycle ? [String(x.lastCycle)] : [] }));
    if (c?.pcc && !list.some((x) => x.id === c.pcc)) list.unshift({ id: c.pcc, name: fecCommitteeGet(c.pcc)?.name || c.pcc, role: "principal", cycles: [] });
    return res.json({ candId: id, name: c?.name || "", committees: list });
  });

  app.get("/api/tn/candidate/find", async (req, res) => {
    const q = qstr(req.query.q).trim();
    const toks = tokensOf(q);
    if (!toks.length) return fail(res, 400, "Type a candidate's name (at least two letters).");
    const out = { q, federal: [], state: [], notes: [], stored: req.query.web !== "1" }, cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "";
    out.period = periodOf(cycle);
    const storedFederal = () => {
      const claimed = new Set(); // a committee reused across candidacies (House → Senate) is listed once
      return fecCandidatesTN(toks).slice(0, 6).map(storedCandidate).map((s) => ({ ...s, committees: s.committees.filter((x) => !claimed.has(x.id) && claimed.add(x.id)) }));
    };
    if (out.stored) { // the normal search: no requests to the FEC or the state
      out.federal = storedFederal();
      out.state = stateAccounts(tnEntitySearch({ q: toks.join(" "), limit: 200 }).rows.filter((r) => hasAll(r.name, toks)));
      out.checkedAt = out.federal.length && out.federal.every((f) => f.checkedAt) ? Math.min(...out.federal.map((f) => f.checkedAt)) : null;
      out.local = localAccounts(q, [...out.federal, ...out.state].map((x) => x.name), cycle);
      return res.json(out);
    }
    try {
      const seen = new Map();
      // the FEC matches whole words; try the phrase, then each word (surname last = most likely), keep rows containing every word
      for (const term of [q, ...[...toks].reverse()]) {
        const d = await fecFetch("candidates/search/", { q: term, state: "TN", per_page: "50" });
        for (const c of d.results || []) if (hasAll(c.name, toks) && !seen.has(c.candidate_id)) seen.set(c.candidate_id, c);
        if (seen.size) break;
      }
      const raw = [...seen.values()].sort((a, b) => (Number(b.candidate_status === "C") - Number(a.candidate_status === "C"))
        || String(Math.max(0, ...(b.cycles || []))).localeCompare(String(Math.max(0, ...(a.cycles || [])))));
      const claimed = new Set(); // a committee reused across candidacies (House → Senate) is listed once
      for (const c of raw.slice(0, 6)) {
        const all = await affiliatedCommittees(c);
        const entry = {
          candId: c.candidate_id, name: c.name, party: c.party_full || c.party || "", office: c.office,
          district: c.office === "H" ? String(c.district || "").padStart(2, "0") : "",
          cycles: (c.cycles || []).map(String).sort().reverse(), incumbent: c.incumbent_challenge_full || "",
          active: c.candidate_status === "C", committees: all,
        };
        probeSet(askedKey(c.candidate_id), String(all.length), entry); // the next stored search answers with this
        out.federal.push({ ...entry, checkedAt: Date.now(), committees: all.filter((pc) => !claimed.has(pc.id) && claimed.add(pc.id)) });
      }
    } catch (e) { out.notes.push(`Federal lookup failed: ${e.message}`); out.federal = storedFederal(); }

    let rows = [];
    {
      try { // TREF indexes candidates by last name; search the longest word first
        for (const term of [...toks].sort((a, b) => b.length - a.length).slice(0, 2)) {
          const data = await searchCandidatesPacs({ name: `%${term}`, type: "both", full: true });
          if (data.entities?.length) tnEntityUpsertMany(data.entities);
          rows = (data.entities || []).filter((r) => hasAll(r.name, toks));
          if (rows.length) break;
        }
      } catch (e) { out.notes.push(`State lookup failed: ${e.message}`); }
    }
    rows = [...rows, ...tnEntitySearch({ q: toks.join(" "), limit: 200 }).rows.filter((r) => hasAll(r.name, toks))]; // what was already stored stays listed
    out.state = stateAccounts(rows);
    out.local = localAccounts(q, [...out.federal, ...out.state].map((x) => x.name), cycle);
    out.checkedAt = Date.now();
    res.json(out);
  });

  // =====================================================================================
  //  Background pull of a committee's itemized receipts (FEC API, 100 rows per call)
  // =====================================================================================
  // Used when the bulk file hasn't been loaded. Largest-first, stored permanently, resumable.
  // A pass that reads every line, from the first page to the last, also clears out what it did not bring:
  // the committee's own rows from report versions that were amended since (server/twice.js). Such a pass
  // runs the first time, when it is asked for by name ("restart"), and when the FEC lists fewer lines
  // than are on file here.
  const pull = { running: false, startedAt: null, finishedAt: null, items: [], current: null, status: "", errors: [] };
  const pullKey = (cmte, cycle) => `fec:pullall:${cmte}:${cycle}`;
  const pullState = (cmte, cycle) => probeGet(pullKey(cmte, cycle))?.payload || null;
  const cursorOf = (d) => (d.pagination?.last_indexes ? Object.fromEntries(Object.entries(d.pagination.last_indexes).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])) : null);
  async function fecPage(params) {
    for (let attempt = 0; ; attempt++) {
      try { return await fecFetch("schedules/schedule_a/", params); }
      catch (e) {
        const limited = /rate limit|429|OVER_RATE/i.test(e.message);
        if (limited && attempt < 40) { pull.status = "Waiting for the FEC rate limit to reset…"; await sleep(65_000); pull.status = ""; continue; }
        if (!limited && attempt < 2) { await sleep(2000); continue; }
        throw e;
      }
    }
  }
  async function pullCommitteeCycle(item, cap) {
    const { committee, cycle } = item;
    const closed = Number(cycle) < CUR_CYCLE;
    const prev = pullState(committee, cycle);
    const save = (st) => probeSet(pullKey(committee, cycle), String(st.available ?? ""), { ...st, at: Date.now() });
    const base = { committee_id: committee, two_year_transaction_period: String(cycle), per_page: "100" };
    let again = Boolean(item.restart && prev?.complete); // read every line again, from the top
    if (prev?.complete && !again) {
      if (closed || Date.now() - (prev.at || 0) < DAY) { Object.assign(item, { pulled: prev.pulled, available: prev.available, complete: true, skipped: true }); return; }
      // open cycle, complete once already: only what was filed since — newest first, stop at the first page with nothing new
      let cursor = null, added = 0, available = prev.available;
      for (let page = 0; page < 400; page++) {
        const d = await fecPage({ ...base, sort: "-contribution_receipt_date", ...(cursor || {}) });
        const results = d.results || [];
        available = d.pagination?.count ?? available;
        const known = contribExistingCount("fec", results.map((r) => r.sub_id));
        ingestScheduleA(results);
        added += results.length - known;
        Object.assign(item, { pulled: (prev.pulled || 0) + added, available });
        cursor = cursorOf(d);
        if (!cursor || results.length < 100 || known === results.length) break;
        await sleep(250);
      }
      save({ available, pulled: (prev.pulled || 0) + added, complete: true, cursor: null, fullAt: prev.fullAt || null });
      item.complete = true;
      // more of its own lines on file than the FEC lists: some are from report versions it has replaced.
      // Read every line again, when that fits in this run and was not done in the last week.
      const stored = contribRecipientRowCount(committee, cycle);
      again = available > 0 && stored > available && available <= cap && Date.now() - (prev.fullAt || 0) > 7 * DAY;
      if (!again) return;
    }
    const startedAt = again || !prev?.cursor ? Date.now() : prev.startedAt || null; // a pass picked up again keeps the moment it began
    let cursor = again ? null : prev?.cursor || null, pulled = cursor ? prev.pulled || 0 : 0, available = prev?.available ?? null, complete = false, pages = 0;
    while (true) {
      const d = await fecPage({ ...base, sort: "-contribution_receipt_amount", ...(cursor || {}) });
      const results = d.results || [];
      ingestScheduleA(results);
      available = d.pagination?.count ?? available;
      pulled += results.length;
      Object.assign(item, { pulled, available });
      cursor = cursorOf(d);
      if (!cursor || results.length < 100) { complete = true; break; }
      if (pulled >= cap) break;
      if (++pages === 1 || pages % 10 === 0) save({ available, pulled, complete: false, cursor, startedAt });
      await sleep(250);
    }
    save({ available, pulled, complete, cursor: complete ? null : cursor, startedAt: complete ? null : startedAt, fullAt: complete ? Date.now() : prev?.fullAt || null });
    item.complete = complete;
    // Every line was read from the top: the committee's own rows this pass did not bring are from report
    // versions the FEC no longer lists. Only when the pass really wrote what the FEC says there is.
    if (complete && startedAt && available > 0 && contribOwnRowsSince(committee, cycle, startedAt) >= available * 0.98) {
      const gone = contribRemoveReplaced("own", { committee, cycle, before: startedAt });
      item.removed = gone.rows; item.removedAmount = gone.amount;
    }
  }
  async function runPull(pairs, cap) {
    Object.assign(pull, { running: true, startedAt: Date.now(), finishedAt: null, errors: [], status: "", current: null,
      items: pairs.map((p) => ({ ...p, pulled: 0, available: null, complete: false, done: false })) });
    for (const item of pull.items) {
      pull.current = `${item.committee} · ${item.cycle}`;
      try { await pullCommitteeCycle(item, cap); }
      catch (e) { item.error = e.message; pull.errors.push(`${item.committee} ${item.cycle}: ${e.message}`); }
      item.done = true;
    }
    Object.assign(pull, { running: false, finishedAt: Date.now(), current: null, status: "" });
  }
  const cleanCommittees = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).toUpperCase()).filter((x) => /^C\d{5,9}$/.test(x)))].slice(0, 12);
  const cleanCycles = (v) => [...new Set((Array.isArray(v) ? v : []).map(String).filter((x) => /^(19|20)\d{2}$/.test(x) && Number(x) % 2 === 0))].slice(0, 10);
  const cleanState = (v) => (Array.isArray(v) ? v : []).slice(0, 6)
    .map((s) => ({ tnId: String(s?.tnId || ""), name: String(s?.name || "").trim().slice(0, 120) })).filter((s) => /^\d{1,12}$/.test(s.tnId));

  const cleanLocal = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x?.filerId || x || "").toUpperCase()).filter((x) => /^[A-Z0-9-]{4,60}$/.test(x)))].slice(0, 8);

  // Is this committee+period fully covered by a bulk individual-contributions load?
  const bulkCover = (committee, cycle) => {
    try {
      const meta = JSON.parse(settingGet(`bulkIndiv:${cycle}`) || "null");
      if (!meta) return null;
      const list = JSON.parse(settingGet(`bulkIndivCmtes:${cycle}`) || "[]");
      return list.includes(committee) ? meta : null;
    } catch { return null; }
  };

  app.get("/api/tn/candidate/pull", (_req, res) => res.json(pull));
  app.post("/api/tn/candidate/pull", (req, res) => {
    if (pull.running) return res.json({ ...pull, alreadyRunning: true });
    const committees = cleanCommittees(req.body?.committees), cycles = cleanCycles(req.body?.cycles);
    if (!committees.length || !cycles.length) return fail(res, 400, "Pick at least one federal committee and one cycle.");
    const cap = req.body?.full ? 500_000 : Math.min(20_000, Math.max(500, Number(req.body?.cap) || 3000));
    // the automatic first-look pull is skipped where the bulk file already covers the committee; an explicit "pull the rest" still runs
    const pairs = committees.flatMap((committee) => cycles.map((cycle) => ({ committee, cycle, restart: req.body?.restart === true }))).filter((p) => req.body?.full || !bulkCover(p.committee, p.cycle));
    if (!pairs.length) return res.json({ started: false, reason: "Covered by the bulk file." });
    runPull(pairs, cap).catch((e) => { pull.running = false; pull.errors.push(e.message); });
    res.json({ started: true, pairs: pairs.length, cap });
  });

  // =====================================================================================
  //  The merged donor set (shared by donors / geo / employers)
  // =====================================================================================
  // Federal side reads the stored ledger. State side reads the itemized contributor schedules of
  // the account's actual filed reports — NOT TREF's contribution search, which silently stops at
  // 500 rows per query (verified Nov 2026: 500 rows / $57K for an account whose reports itemize
  // 52,890 gifts / $13.7M). Records that are the same donor written differently are merged
  // (server/identity.js); transfers from committees that are themselves selected are dropped so
  // their money isn't counted twice.
  const builtCache = new Map(); // short-lived: the three views of one selection share one build
  async function buildDonors(body) {
    const committees = cleanCommittees(body?.committees), state = cleanState(body?.state), local = cleanLocal(body?.local);
    // The app's period: one two-year cycle for federal, state and local alike, or "" for every year on file.
    // (A caller that names no period gets the federal cycles it lists and every year of the rest, as before.)
    const period = typeof body?.cycle === "string" ? (isCycle(body.cycle) ? body.cycle : "") : null;
    const cycles = period == null ? cleanCycles(body?.cycles) : period ? [period] : [];
    const inPeriod = (day, year) => !period || cycleOf(day || "", year) === period;
    if (!committees.length && !state.length && !local.length) throw Object.assign(new Error("Pick at least one federal committee, state account or local account."), { status: 400 });
    const sig = JSON.stringify({ committees, cycles, period, state, local, merges: merge?.state.version || 0, paid: paid?.tag() });
    const hit = builtCache.get(sig);
    if (hit && Date.now() - hit.at < 45_000 && !pull.running && !wantsRefresh()) return hit.value;

    const groups = [];
    const conduits = { total: 0, count: 0, names: [] };
    const selectedNames = new Set(committees.map((c) => parseDonorName(fecCommitteeGet(c)?.name || "").org).filter(Boolean));
    let transfersDropped = 0;

    const coverage = [];
    if (committees.length) {
      for (const g of contribRecipientDonorGroups(committees, { cycles })) {
        const upper = String(g.name || "").toUpperCase();
        if (CONDUIT_RE.test(upper)) { conduits.total += g.total; conduits.count += g.count; if (!conduits.names.includes(g.name)) conduits.names.push(g.name); continue; }
        if (selectedNames.size && !upper.includes(",") && selectedNames.has(parseDonorName(g.name).org)) { transfersDropped += Number(g.total) || 0; continue; }
        groups.push({ key: g.donorKey, name: g.name, city: g.city || "", st: g.state || "", zip: g.zip || "", employer: g.employer || "", occupation: g.occupation || "",
          type: g.entityType || "", refs: [`K|${g.donorKey}`], localAmt: 0, localCount: 0, federal: Number(g.total) || 0, stateAmt: 0, fedCount: Number(g.count) || 0, stateCount: 0, firstDate: g.firstDate || null, lastDate: g.lastDate || null });
      }
      for (const c of committees) for (const cy of (cycles.length ? cycles : [""])) {
        const st = cy ? pullState(c, cy) : null, bulk = cy ? bulkCover(c, cy) : null;
        coverage.push({ committee: c, name: fecCommitteeGet(c)?.name || c, cycle: cy, stored: contribRecipientRowCount(c, cy), available: st?.available ?? null,
          // "complete" = every line the committee itemized (API pull finished). The bulk file is
          // narrower by design: donors whose giving passed $200, without the small earmarked gifts
          // committees also itemize — so a bulk load is reported separately, not as complete.
          complete: Boolean(st?.complete), bulkAt: bulk?.at ?? null, asOf: st?.at ?? null });
      }
    }

    const stateAccounts = [];
    const stateSpending = [];
    for (const acct of state) {
      try {
        const led = await tnLedgerData(acct.tnId, acct.name, wantsRefresh(), 80);
        const byYear = new Map(), slots = new Map();
        for (const c of led.contribs || []) {
          const who = parseTnContributor(c);
          if (!who.name || !inPeriod(normDate(c.date), c.year)) continue;
          const amt = Number(c.amount) || 0;
          const k = normalizeDonorKey(who.name, who.state);
          let d = slots.get(k);
          if (!d) { d = { key: k, name: who.name, city: who.city, st: who.state, zip: who.zip, employer: "", occupation: "", type: /individual/i.test(c.type || "") ? "IND" : (c.type || ""),
            refs: [`K|${k}`], localAmt: 0, localCount: 0, federal: 0, stateAmt: 0, fedCount: 0, stateCount: 0, firstDate: null, lastDate: null }; slots.set(k, d); }
          if (!d.occupation && who.occupation) d.occupation = who.occupation;
          if (!d.employer && who.employer) d.employer = who.employer;
          d.stateAmt += amt; d.stateCount++;
          const iso = normDate(c.date);
          if (iso) { if (!d.firstDate || iso < d.firstDate) d.firstDate = iso; if (!d.lastDate || iso > d.lastDate) d.lastDate = iso; }
          const y = byYear.get(c.year) || { year: c.year, count: 0, total: 0 };
          y.count++; y.total += amt; byYear.set(c.year, y);
        }
        groups.push(...slots.values());
        for (const e of led.expenditures || []) if (inPeriod(normDate(e.date), e.year)) stateSpending.push({ account: acct.name, name: e.name, purpose: e.purpose || "", amount: Number(e.amount) || 0, date: normDate(e.date), type: e.type || "" });
        stateAccounts.push({ tnId: acct.tnId, name: acct.name || led.name, reportsRead: led.reportsRead, reportsTotal: led.reportsTotal, partial: Boolean(led.partial),
          itemized: led.totalReceived, reportedReceipts: led.reportedReceipts ?? null, spent: led.totalSpent ?? null, note: led.note,
          years: [...byYear.values()].map((y) => ({ ...y, total: Math.round(y.total) })).sort((a, b) => String(b.year).localeCompare(String(a.year))) });
      } catch (e) { stateAccounts.push({ tnId: acct.tnId, name: acct.name, error: e.message }); }
    }

    // County and city accounts: one donor per name per county. They join the others on name and ZIP, or
    // because someone approved it in the merge queue; a name alone makes them a possible match only.
    const localAccountsRead = [], d0 = db();
    if (local.length && d0) {
      const slots = new Map();
      for (const id of local) {
        const f = d0.prepare("SELECT f.filer_id id, f.display name, f.office, f.sub, COALESCE(f.county, s.county) county FROM local_filer f JOIN local_source s ON s.sub = f.sub WHERE f.filer_id = ?").get(id);
        if (!f) continue;
        const items = d0.prepare(`SELECT i.name, i.norm, i.kind, i.date, i.amount, i.city, i.state, i.zip, i.employer, i.occupation, i.purpose, i.review, d.period_end pe, d.period_start ps, d.submitted sub
          FROM local_item i LEFT JOIN local_doc d ON d.doc_id = i.doc_id WHERE i.filer_id = ? AND i.review IN ('ok','approved','edited','pending')`).all(id);
        let itemized = 0, held = 0, heldAmt = 0;
        for (const r of items) {
          // a row with no date of its own belongs to the period of the report it is in (server/rollup.js)
          if (period && localCycleOf(r.date, r.pe, r.ps, r.sub) !== period) continue;
          if (r.review === "pending") { held++; heldAmt += r.amount; continue; }
          if (r.kind === "expenditure") { stateSpending.push({ account: f.name, name: r.name, purpose: r.purpose || "", amount: Number(r.amount) || 0, date: r.date, type: "" }); continue; }
          if (r.kind !== "contribution" && r.kind !== "inkind") continue;
          itemized += r.amount;
          const ref = `${f.sub}|${r.norm}`, p = parseLocal(r.name);
          let g = slots.get(ref);
          if (!g) { g = { key: `local:${ref}`, local: ref, county: f.county, name: r.name, city: "", st: "", zip: "", employer: "", occupation: "", type: p.person ? "IND" : "", zipOnly: true, refs: [`L|${ref}`],
            federal: 0, stateAmt: 0, localAmt: 0, fedCount: 0, stateCount: 0, localCount: 0, firstDate: null, lastDate: null }; slots.set(ref, g); }
          for (const [k, v] of [["city", r.city], ["st", r.state], ["zip", r.zip], ["employer", r.employer], ["occupation", r.occupation]]) if (!g[k] && v) g[k] = v;
          g.localAmt += r.amount; g.localCount++;
          if (r.date) { if (!g.firstDate || r.date < g.firstDate) g.firstDate = r.date; if (!g.lastDate || r.date > g.lastDate) g.lastDate = r.date; }
        }
        const unread = d0.prepare("SELECT COUNT(*) n FROM local_doc WHERE filer_id = ? AND kind IN ('cfd','interim') AND efiled = 0 AND extract_status != 'done'").get(id).n;
        localAccountsRead.push({ filerId: f.id, name: f.name, office: f.office, county: f.county, itemized: round2(itemized), held, heldAmt: round2(heldAmt), unread });
      }
      groups.push(...slots.values());
    }

    const before = groups.length;
    const merged = mergeDonorGroups(groups, {
      weight: (g) => g.federal + g.stateAmt + (g.zipOnly ? 0 : g.localAmt), // a fuller federal or state record gives the name
      links: merge?.links() || [],
      combine: (into, from) => {
        into.localAmt += from.localAmt; into.localCount += from.localCount; into.refs.push(...from.refs);
        into.federal += from.federal; into.stateAmt += from.stateAmt; into.fedCount += from.fedCount; into.stateCount += from.stateCount;
        if (from.firstDate && (!into.firstDate || from.firstDate < into.firstDate)) into.firstDate = from.firstDate;
        if (from.lastDate && (!into.lastDate || from.lastDate > into.lastDate)) into.lastDate = from.lastDate;
        for (const f of ["employer", "occupation", "city", "st", "zip", "type"]) if (!into[f] && from[f]) into[f] = from[f];
      },
    });
    // the state has a contract with, or gave a grant to, this donor or the employer they list
    const statePaid = (d) => {
      const p = paid?.paidFor({ name: d.name, employer: d.employer, org: isOrgName(d.name, d.type) });
      return p && !p.public ? { key: p.key, name: p.name, how: p.how } : null;
    };
    const queue = localAccountsRead.length ? await possibleMatches(merged) : { items: [], total: 0, amount: 0 };
    const approved = new Set((merge?.links() || []).map(([l]) => l));
    const donors = merged.map(({ zipOnly, ...d }) => ({ ...d, federal: round2(d.federal), stateAmt: round2(d.stateAmt), localAmt: round2(d.localAmt), total: round2(d.federal + d.stateAmt + d.localAmt), count: d.fedCount + d.stateCount + d.localCount,
      possible: queue.byRef?.get(d.refs[0]) || 0, approved: d.refs.filter((r) => approved.has(r)).length, paid: statePaid(d) }))
      .sort((a, b) => b.total - a.total);
    delete queue.byRef;
    const systems = (d) => Number(d.federal !== 0) + Number(d.stateAmt !== 0) + Number(d.localAmt !== 0);
    const value = {
      donors, coverage, stateAccounts, period: periodOf(period || ""), legislator: state.find((a) => bills?.memberOf(a.tnId))?.tnId || null, localAccounts: localAccountsRead, queue, stateSpending, committees, cycles,
      conduits: { ...conduits, total: Math.round(conduits.total) }, transfersDropped: Math.round(transfersDropped), mergedRecords: before - donors.length,
      totals: { donors: donors.length, federal: Math.round(donors.reduce((a, d) => a + d.federal, 0)), state: Math.round(donors.reduce((a, d) => a + d.stateAmt, 0)),
        local: Math.round(donors.reduce((a, d) => a + d.localAmt, 0)), both: donors.filter((d) => systems(d) > 1).length, gifts: donors.reduce((a, d) => a + d.count, 0) },
    };
    builtCache.set(sig, { at: Date.now(), value });
    if (builtCache.size > 4) builtCache.delete(builtCache.keys().next().value);
    return value;
  }
  // Local donors on this page who share a name with another donor on it
  async function possibleMatches(merged) {
    let zc = {};
    try { zc = await zipCounty(); } catch { /* one kind of evidence less */ }
    const byName = new Map(), items = [], byRef = new Map();
    for (const d of merged) { if (d.local && d.refs.every((r) => r.startsWith("L|"))) continue; const p = parseLocal(d.name), k = nameKey(p); if (k) (byName.get(k) || byName.set(k, []).get(k)).push({ d, p }); }
    for (const l of merged) {
      if (!l.local || !l.refs.every((r) => r.startsWith("L|")) || isPlaceholder(l.name)) continue;
      const p = parseLocal(l.name), k = nameKey(p), near = (k && byName.get(k)) || [];
      const list = near.filter((x) => compatible(p, x.p)).map((x) => ({ ...x, donorKey: x.d.refs.find((r) => r.startsWith("K|"))?.slice(2) })).filter((x) => x.donorKey && (!merge || x.d.refs.filter((r) => r.startsWith("K|")).every((r) => merge.open(l.local, r.slice(2)))));
      if (!list.length) continue;
      const rivals = names?.rivals(l.local) ?? null;
      const matches = list.map(({ d, p: dp, donorKey }) => ({ donorKey, name: d.name, city: d.city, state: d.st, zip: d.zip, employer: d.employer, federal: round2(d.federal), stateAmt: round2(d.stateAmt), total: round2(d.federal + d.stateAmt), n: d.fedCount + d.stateCount,
        ...weigh({ p, county: l.county, employer: l.employer }, { p: dp, zip: d.zip, city: d.city, state: d.st, employer: d.employer }, { zipCounty: zc, cityCounty: names?.cityCounty() || {}, rivals }) })).sort((a, b) => b.strength - a.strength || b.total - a.total).slice(0, 8);
      items.push({ local: l.local, name: l.name, county: l.county, city: l.city, zip: l.zip, employer: l.employer, total: round2(l.localAmt), n: l.localCount, strength: matches[0].strength, matches });
      byRef.set(l.refs[0], matches.length);
    }
    items.sort((a, b) => b.strength - a.strength || b.total - a.total);
    return { items: items.slice(0, 500), total: items.length, amount: Math.round(items.reduce((a, i) => a + i.total, 0)), byRef };
  }
  const guard = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { fail(res, e.status || 502, e.message); }
  };

  app.post("/api/tn/candidate/donors", guard(async (req, res) => {
    const b = await buildDonors(req.body);
    const { stateSpending, ...rest } = b; // spending has its own endpoint
    res.json({ ...rest, pull: { running: pull.running } });
  }));

  // =====================================================================================
  //  Geography
  // =====================================================================================
  // ZIP → Tennessee county, from the Census 2020 ZCTA-to-county relationship file (fetched once,
  // kept in settings). A ZIP that straddles counties goes to the county holding most of its land.
  let zipCountyMem = null;
  async function zipCounty() {
    if (zipCountyMem) return zipCountyMem;
    try { const saved = JSON.parse(settingGet("tnZipCounty") || "null"); if (saved && Object.keys(saved).length > 300) return (zipCountyMem = saved); } catch { /* refetch */ }
    const { map } = await readCensusZips();
    return (zipCountyMem = map);
  }
  // the Census file, read and kept: which county holds most of each ZIP code, and which ZIP codes touch more than one county
  const CENSUS_ZIPS = "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt";
  async function readCensusZips() {
    const r = await fetch(CENSUS_ZIPS, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`Census ZIP-county file → HTTP ${r.status}`);
    const { map, cross } = readZipCounties(await r.text());
    if (Object.keys(map).length < 300) throw new Error("Census ZIP-county file parsed to too few Tennessee ZIPs — format may have changed.");
    settingSet("tnZipCounty", JSON.stringify(map)); settingSet("tnZipCross", JSON.stringify(cross));
    return { map, cross };
  }
  // The ZIP codes that cross a county line (zip → every county it touches). Kept with the list above; read from
  // the same Census file once if the list on file was made before this was kept.
  let zipCrossMem = null;
  async function zipCross() {
    if (zipCrossMem) return zipCrossMem;
    try { const saved = JSON.parse(settingGet("tnZipCross") || "null"); if (saved && typeof saved === "object") return (zipCrossMem = saved); } catch { /* read it again */ }
    return (zipCrossMem = (await readCensusZips()).cross);
  }
  // For the counties picked on the map: which of their ZIP codes also lie partly in another county, and how much
  // of the gifts on file those ZIP codes carry. A gift from one is counted in the county holding most of the ZIP
  // code, so a page narrowed to counties can say how much of what it shows rests on that rule.
  app.get("/api/tn/place/crossing", guard(async (req, res) => {
    const place = placeAsked(req.query.counties), cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : "";
    if (!place) return res.json({ counties: [], zips: 0, known: true, crossing: [], gifts: { total: 0, n: 0 }, period: periodOf(cycle) });
    const mine = zipsOf(await zipCounty(), place);
    let cross = null;
    try { cross = await zipCross(); } catch { cross = null; }
    if (!cross) return res.json({ counties: place.names, zips: mine.length, known: false, crossing: [], gifts: null, period: periodOf(cycle) });
    const crossing = mine.filter((z) => cross[z]).map((z) => ({ zip: z, also: cross[z].filter((c) => !place.set.has(c)).map((c) => (c === OUTSIDE ? "another state" : `${TN_COUNTIES[c] || c} County`)) })).filter((x) => x.also.length);
    const d = rawDb(), sum = d ? d.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount), 0) total FROM contributions WHERE zip >= ? AND zip < ? AND kind = 'contribution' AND memo = 0 ${cycle ? `AND ${giftCycleSql()} = '${cycle}'` : ""}`) : null;
    const gifts = { total: 0, n: 0 };
    if (sum) for (const x of crossing) { const r = sum.get(x.zip, `${x.zip}~`); gifts.total += r.total; gifts.n += r.n; }
    return res.json({ counties: place.names, zips: mine.length, known: true, crossing, gifts: { total: Math.round(gifts.total * 100) / 100, n: gifts.n }, period: periodOf(cycle) });
  }));

  app.post("/api/tn/candidate/geo", guard(async (req, res) => {
    const b = await buildDonors(req.body);
    let zc = {}, zcNote;
    try { zc = await zipCounty(); } catch (e) { zcNote = `County breakdown unavailable (${e.message}).`; }
    const add = (m, k, d, extra) => { if (!k) return; const g = m.get(k) || { name: k, total: 0, donors: 0, ...extra }; g.total += d.total; g.donors++; m.set(k, g); };
    const states = new Map(), counties = new Map(), zips = new Map(), cities = new Map();
    let inState = 0, outState = 0, unknown = 0, noZipTN = 0, orgs = 0;
    for (const d of b.donors) {
      // geography is about people: a committee's mailing address says nothing about where its money came from
      if (!(d.type ? /^IND/i.test(d.type) : d.name.includes(","))) { orgs += d.total; continue; }
      if (!d.st) { unknown += d.total; continue; }
      add(states, d.st, d);
      if (d.st === "TN") {
        inState += d.total;
        const fips = d.zip ? zc[d.zip] : null;
        if (fips) add(counties, `${TN_COUNTIES[fips] || fips} County`, d, { fips });
        else noZipTN += d.total;
        if (d.zip) add(zips, d.zip, d, { city: d.city, county: fips ? TN_COUNTIES[fips] : "" });
        if (d.city) add(cities, d.city.toUpperCase(), d);
      } else outState += d.total;
    }
    const top = (m, n) => [...m.values()].sort((x, y) => y.total - x.total).slice(0, n).map((g) => ({ ...g, total: Math.round(g.total) }));
    res.json({ inState: Math.round(inState), outState: Math.round(outState), unknown: Math.round(unknown), tnWithoutCounty: Math.round(noZipTN), orgs: Math.round(orgs),
      states: top(states, 60), counties: top(counties, 95), zips: top(zips, 40), cities: top(cities, 40), ...(zcNote ? { note: zcNote } : {}) });
  }));

  // =====================================================================================
  //  Employers × federal awards — who gives, and who gets
  // =====================================================================================
  // Index of organizations receiving federal awards performed in Tennessee for a fiscal year
  // (USAspending recipient totals, up to 3,000 largest), keyed by normalized name.
  async function tnRecipients(fy) {
    const ttl = fy < currentFY() - 1 ? 30 * DAY : 2 * DAY;
    return cached(`usa:tnrecips:v1:${fy}`, ttl, async () => {
      const filters = { time_period: [{ start_date: `${fy - 1}-10-01`, end_date: `${fy}-09-30` }], place_of_performance_locations: [{ country: "USA", state: "TN" }] };
      const list = [];
      for (let page = 1; page <= 30; page++) {
        const d = await usa("search/spending_by_category/recipient/", { filters, limit: 100, page });
        for (const r of d.results || []) if (r.name && !/^MULTIPLE RECIPIENTS$/i.test(r.name) && !/REDACTED/i.test(r.name)) list.push({ name: r.name, amount: Number(r.amount) || 0, id: r.recipient_id || null });
        if (!d.page_metadata?.hasNext) break;
      }
      return { fy, list };
    }, { force: wantsRefresh() });
  }
  app.post("/api/tn/candidate/employers", guard(async (req, res) => {
    const b = await buildDonors(req.body);
    const fy = /^20\d{2}$/.test(String(req.body?.fy || "")) ? Number(req.body.fy) : currentFY() - 1;
    // roll donors up by employer (people) or by the organization itself (PACs, businesses)
    const emp = new Map();
    for (const d of b.donors) {
      const person = d.type ? /^IND/i.test(d.type) : d.name.includes(",");
      const raw = person ? d.employer : d.name;
      const key = person ? normalizeEmployerName(raw) : normalizeEmployerName(parseDonorName(raw).org || raw).replace(/\s+(EMPLOYEES?|EMPLOYEE OWNERS|GOOD GOVERNMENT( FUND)?|FEDERAL)$/g, "").trim();
      if (!key || GENERIC_EMPLOYER.test(key)) continue;
      const g = emp.get(key) || { key, name: raw, people: 0, peopleTotal: 0, orgTotal: 0, donors: [] };
      if (person) { g.people++; g.peopleTotal += d.total; if (g.donors.length < 5) g.donors.push({ name: d.name, total: d.total, occupation: d.occupation }); }
      else g.orgTotal += d.total;
      emp.set(key, g);
    }
    let recips = { list: [] }, note;
    try { recips = await tnRecipients(fy); } catch (e) { note = `Federal award lookup failed (${e.message}) — employers are listed without awards.`; }
    // state lobbying cross-reference (Ethics Commission roster): employers that retain lobbyists, and
    // donors whose name matches a registered lobbyist
    let lobby = { employers: new Map(), people: new Map(), year: "" };
    try { lobby = await lobbyIndex(); } catch { /* optional */ }
    const exact = new Map(), all = [];
    for (const r of recips.list) { const k = normalizeEmployerName(r.name); if (!exact.has(k)) exact.set(k, r); all.push({ k, r }); }
    const substantial = (k) => k.length >= 10 || k.split(" ").length >= 2;
    const out = [];
    for (const g of emp.values()) {
      let award = exact.get(g.key) ? { ...exact.get(g.key), match: "exact" } : null;
      if (!award && substantial(g.key)) {
        const hit = all.find(({ k }) => (k.startsWith(`${g.key} `) || (substantial(k) && g.key.startsWith(`${k} `))));
        if (hit) award = { ...hit.r, match: "partial" };
      }
      const lob = lobby.employers.get(g.key);
      out.push({ employer: g.name, key: g.key, people: g.people, peopleTotal: round2(g.peopleTotal), orgTotal: round2(g.orgTotal), total: round2(g.peopleTotal + g.orgTotal),
        donors: g.donors.sort((x, y) => y.total - x.total), award: award ? { recipient: award.name, amount: Math.round(award.amount), match: award.match } : null,
        lobby: lob ? { id: lob.id, name: lob.name } : null });
    }
    const lobbyistDonors = [];
    for (const d of b.donors) {
      const p = parseDonorName(d.name);
      if (!p.person) continue;
      const hits = lobby.people.get(`${p.last}|${p.first}`);
      if (!hits) continue;
      // a shared name is weak evidence on its own; a lobbying occupation or the same city makes it strong
      const strong = /LOBBY|GOVERNMENT (RELATIONS|AFFAIRS)|PUBLIC AFFAIRS|GOVT/i.test(`${d.occupation} ${d.employer}`) || hits.some((h) => h.city && d.city && h.city.toUpperCase() === d.city.toUpperCase());
      lobbyistDonors.push({ name: d.name, city: d.city, st: d.st, employer: d.employer, occupation: d.occupation, total: d.total, federal: d.federal, stateAmt: d.stateAmt,
        lobbyistId: hits[0].id, lobbyistName: hits[0].name, confidence: strong ? "strong" : "name only" });
    }
    lobbyistDonors.sort((x, y) => (x.confidence === y.confidence ? y.total - x.total : x.confidence === "strong" ? -1 : 1));
    out.sort((x, y) => y.total - x.total);
    const withAward = out.filter((e) => e.award);
    res.json({ fy, employers: out.slice(0, 400), matched: withAward.sort((x, y) => y.award.amount - x.award.amount).slice(0, 200),
      totals: { employers: out.length, matched: withAward.length, givenByMatched: Math.round(withAward.reduce((a, e) => a + e.total, 0)), awardsToMatched: Math.round(withAward.reduce((a, e) => a + e.award.amount, 0)) },
      lobbying: { year: lobby.year, employers: out.filter((e) => e.lobby).slice(0, 150), lobbyists: lobbyistDonors.slice(0, 150),
        totals: { employers: out.filter((e) => e.lobby).length, employerGiving: Math.round(out.filter((e) => e.lobby).reduce((a, e) => a + e.total, 0)),
          lobbyists: lobbyistDonors.filter((l) => l.confidence === "strong").length, lobbyistGiving: Math.round(lobbyistDonors.filter((l) => l.confidence === "strong").reduce((a, l) => a + l.total, 0)) } },
      recipientsIndexed: recips.list.length, ...(note ? { note } : {}) });
  }));

  // =====================================================================================
  //  Spending + outside money
  // =====================================================================================
  app.post("/api/tn/candidate/spending", guard(async (req, res) => {
    const b = await buildDonors(req.body);
    const candIds = [...new Set((Array.isArray(req.body?.candIds) ? req.body.candIds : []).map(String).filter((x) => /^[HSP]\d[A-Z]{2}\d{5}$/.test(x)))].slice(0, 4);
    const roll = (rows, keyOf, n = 25) => {
      const m = new Map();
      for (const r of rows) { const k = String(keyOf(r) || "").trim().toUpperCase(); if (!k) continue; const g = m.get(k) || { name: keyOf(r), total: 0, count: 0 }; g.total += r.amount; g.count++; m.set(k, g); }
      return [...m.values()].sort((x, y) => y.total - x.total).slice(0, n).map((g) => ({ ...g, total: Math.round(g.total) }));
    };
    const out = { state: { total: Math.round(b.stateSpending.reduce((a, r) => a + r.amount, 0)), vendors: roll(b.stateSpending, (r) => r.name), purposes: roll(b.stateSpending, (r) => r.purpose, 15) },
      federal: { total: 0, payees: [], purposes: [], partial: false }, outside: [], notes: [] };
    // federal: the 100 largest disbursements per committee and period (one cached call each)
    const fedRows = [];
    const bulk = (() => { try { return db().prepare("SELECT payee name, purpose, amount FROM fec_spend WHERE cmte_id = ? AND cycle = ? AND memo = 0"); } catch { return null; } })(); // the FEC's whole file, once loaded
    // every year on file: the cycles the FEC's file holds for the committee (nothing new is asked of the FEC)
    const onFile = (c) => { try { return db().prepare("SELECT DISTINCT cycle FROM fec_spend WHERE cmte_id = ? ORDER BY cycle DESC").all(c).map((r) => String(r.cycle)); } catch { return []; } };
    for (const c of b.committees) for (const cy of (b.cycles.length ? b.cycles : onFile(c))) {
      const all = bulk?.all(c, String(cy));
      if (all?.length) { fedRows.push(...all); continue; }
      try {
        const d = await fecFetch("schedules/schedule_b/", { committee_id: c, two_year_transaction_period: cy, sort: "-disbursement_amount", per_page: "100" });
        for (const r of d.results || []) fedRows.push({ name: r.recipient_name, purpose: r.disbursement_description || r.disbursement_purpose_category || "", amount: Number(r.disbursement_amount) || 0 });
        if ((d.pagination?.count || 0) > 100) out.federal.partial = true;
      } catch (e) { out.notes.push(`Federal spending ${c} ${cy}: ${e.message}`); }
    }
    out.federal.total = Math.round(fedRows.reduce((a, r) => a + r.amount, 0));
    out.federal.payees = roll(fedRows, (r) => r.name);
    out.federal.purposes = roll(fedRows, (r) => r.purpose, 15);
    // outside spending for/against the federal candidacy (Schedule E)
    for (const id of candIds) for (const cy of (b.cycles.length ? b.cycles : [CUR_CYCLE, CUR_CYCLE - 2, CUR_CYCLE - 4].map(String)).slice(0, 3)) {
      try {
        const d = await fecFetch("schedules/schedule_e/by_candidate/", { candidate_id: id, cycle: cy, per_page: "100", election_full: "false" });
        for (const r of d.results || []) out.outside.push({ candId: id, cycle: cy, committee: r.committee_name, committeeId: r.committee_id, support: r.support_oppose_indicator === "S", total: Math.round(Number(r.total) || 0), count: r.count });
      } catch (e) { out.notes.push(`Outside spending ${id} ${cy}: ${e.message}`); }
    }
    out.outside.sort((x, y) => y.total - x.total);
    out.period = b.period;
    res.json(out);
  }));

  // =====================================================================================
  //  Place: who gives from here, and to whom
  // =====================================================================================
  app.get("/api/tn/place", guard(async (req, res) => {
    const zip = qstr(req.query.zip).trim(), county = qstr(req.query.county).trim(), city = qstr(req.query.city).trim();
    let zips = [], label = "";
    if (/^\d{5}$/.test(zip)) { zips = [zip]; label = `ZIP ${zip}`; }
    else if (county.split(",").some((c) => /^\d{3}$/.test(c.trim()) && TN_COUNTIES[c.trim()])) { // one county, or the several picked on the map (their codes, with commas)
      const codes = [...new Set(county.split(",").map((c) => c.trim()).filter((c) => /^\d{3}$/.test(c) && TN_COUNTIES[c]))], names = codes.map((c) => TN_COUNTIES[c]).sort();
      const zc = await zipCounty();
      zips = Object.entries(zc).filter(([, f]) => codes.includes(f)).map(([z]) => z);
      label = names.length === 1 ? `${names[0]} County` : names.length <= 3 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} counties` : `${names.length} counties`;
    } else if (city.length >= 2) label = `${city}, TN`;
    else return fail(res, 400, "Give a 5-digit ZIP, a Tennessee county, or a city.");
    const cycle = isCycle(qstr(req.query.cycle)) ? qstr(req.query.cycle) : ""; // the app's period
    const r = contribPlace({ zips, city: zips.length ? "" : city, state: "TN", limit: 100, only: cycle ? { sql: `${giftCycleSql()} = '${cycle}'`, key: cycle } : null });
    let countyOfZip = null;
    if (zips.length === 1) { try { const f = (await zipCounty())[zip]; countyOfZip = f ? { fips: f, name: TN_COUNTIES[f] } : null; } catch { /* optional */ } }
    res.json({ label, zips: zips.length, county: countyOfZip, period: periodOf(cycle), ...r,
      note: "Covers gifts stored with a ZIP code: Tennessee state filings read through the Registry or Candidate donors, federal gifts loaded from the bulk individual file, and anything pulled from the FEC since ZIPs were added." });
  }));

  // =====================================================================================
  //  State independent expenditures, by race
  // =====================================================================================
  app.get("/api/tn/ie", guard(async (req, res) => {
    const year = /^(19|20)\d{2}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : String(new Date().getFullYear());
    const r = await moneySearchAll({ searchType: "expenditures", typeOf: "independent", reportYear: year });
    const H = r.headers || [];
    const ix = (re) => H.findIndex((h) => re.test(h));
    const iAmt = ix(/^amount$/i), iBy = ix(/candidate\/pac name/i), iFor = ix(/^candidate for$/i), iSO = ix(/^s\/o$/i), iVen = ix(/^vendor name$/i), iPur = ix(/^purpose$/i), iDate = ix(/^date$/i);
    const amt = (v) => { const s = String(v || ""); let n = Number(s.replace(/[^0-9.-]/g, "")) || 0; if (/\(.*\)/.test(s)) n = -Math.abs(n); return n; };
    const races = new Map(), spenders = new Map();
    let total = 0;
    for (const row of r.rows || []) {
      const a = amt(row[iAmt]); total += a;
      const target = String(row[iFor] || "").trim() || "(no candidate named)";
      const so = /^o/i.test(String(row[iSO] || "")) ? "oppose" : "support";
      const g = races.get(target) || { candidate: target, support: 0, oppose: 0, count: 0, spenders: new Map(), items: [] };
      g[so] += a; g.count++;
      const by = String(row[iBy] || "").trim();
      const sp = g.spenders.get(`${by}|${so}`) || { name: by, side: so, total: 0 }; sp.total += a; g.spenders.set(`${by}|${so}`, sp);
      if (g.items.length < 40) g.items.push({ by, side: so, amount: a, vendor: row[iVen] || "", purpose: row[iPur] || "", date: row[iDate] || "" });
      races.set(target, g);
      const s2 = spenders.get(by) || { name: by, total: 0, count: 0 }; s2.total += a; s2.count++; spenders.set(by, s2);
    }
    res.json({ year, total: Math.round(total), count: (r.rows || []).length, truncated: Boolean(r.truncated),
      races: [...races.values()].map((g) => ({ candidate: g.candidate, support: Math.round(g.support), oppose: Math.round(g.oppose), total: Math.round(g.support + g.oppose), count: g.count,
        spenders: [...g.spenders.values()].sort((x, y) => y.total - x.total).slice(0, 8).map((s) => ({ ...s, total: Math.round(s.total) })),
        items: g.items.sort((x, y) => y.amount - x.amount) })).sort((x, y) => y.total - x.total),
      spenders: [...spenders.values()].sort((x, y) => y.total - x.total).slice(0, 25).map((s) => ({ ...s, total: Math.round(s.total) })),
      ...(r.note ? { note: r.note } : {}) });
  }));
}
