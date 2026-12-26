// Every outside source the app reads, in one list for the Admin panel: how each is kept current, when it
// was last read, what went wrong last time, and the request that reads it now.
//
// A row's `kind` says how the source stays current:
//   schedule   the app reads it by itself (auto: true), or would if its schedule were switched on (auto: false)
//   button     nothing reads it by itself: the button here does
//   asked      read each time a page needs it, and kept for a while: there is nothing to schedule
//   once       read once and kept: the file does not change
//   upload     the app asks the source for nothing: the reader downloads its file and uploads it in Admin
//   neither    no schedule and no button, with the reason in `note`
// This file asks nothing of any source. It reads what each part of the app already records about itself.
const HOUR = 3_600_000, DAY = 24 * HOUR;
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const json = (v, d) => { try { const x = JSON.parse(v || "null"); return x ?? d; } catch { return d; } };
const first = (list) => (Array.isArray(list) && list.length ? String(list[0]?.message || list[0]) : null);

export function listSources(c) {
  const set = (k) => c.settingGet(k), at = (k) => num(set(k)), on = (k) => set(k) !== "off";
  const one = (sql, ...a) => { try { return c.db.prepare(sql).get(...a) || {}; } catch { return {}; } };
  const rows = [], add = (make) => { try { const r = make(); if (r) rows.push(r); } catch (e) { rows.push({ id: `unread-${rows.length}`, group: "Could not be read", name: "A source’s own record could not be read", from: "", what: e.message, kind: "neither", auto: null, keeps: "", run: null }); } };
  const post = (url, body, label, tip, more) => ({ url, method: "POST", body: body || {}, label: label || "Read now", tip: tip || "", ...(more || {}) });
  const get = (url, label, tip) => ({ url, method: "GET", label: label || "Read now", tip: tip || "" });
  const sched = (enabled) => ({ kind: "schedule", auto: !!enabled });

  // ---------------- Federal ----------------
  const FED = "Federal: the FEC and Congress";
  add(() => {
    const b = c.bulk, s = b.sched(), last = b.last(), every = Math.max(6, Number(s.everyHours) || 168);
    return { id: "fec-bulk", group: FED, name: "FEC bulk files", from: "fec.gov", what: "every committee’s gifts and spending nationwide, and the lists of candidates and committees", ...sched(s.enabled),
      keeps: s.enabled ? `read every ${every >= 48 ? `${Math.round(every / 24)} days` : `${every} hours`}` : "its schedule is switched off (switch it on in the FEC bulk files section below)",
      lastAt: last?.at || null, error: last && !last.ok ? last.error || "the last load failed" : null, nextAt: s.enabled ? b.nextAt() : null, running: b.running(), doing: "loading the files",
      run: post("/api/admin/bulk-import", { cycles: (s.cycles || []).join(",") || "auto", oth: s.oth !== false, indiv: !!s.indiv }, "Load now", "Loads the same files the schedule loads. It runs for several minutes and goes on if you close this page.", { confirm: "Load the FEC’s files now? It takes several minutes and goes on in the background." }),
      note: s.indiv ? "" : "The file of individual donors is not part of the schedule: it is loaded when ticked in the section below, or from a candidate’s page." };
  });
  add(() => { const s = c.congress.status(); return { id: "congress", group: FED, name: "Congress: votes, disclosure reports, lobbyists’ gift reports", from: "clerk.house.gov, senate.gov, lda.gov", what: "roll-call votes, House financial disclosures, LD-203 reports and lobbying filings", ...sched(on("congressAuto")),
    keeps: on("congressAuto") ? "a few minutes of reading each half hour; member lists and disclosures weekly" : "its schedule is switched off", lastAt: s.lastRunAt, error: first(s.errors), running: s.running, doing: s.what,
    run: post("/api/congress/sync", {}, "Check now"), page: { hash: "#/tennessee/congress", label: "Congress" } }; });
  add(() => { const m = c.members(); return { id: "members", group: FED, name: "Members of Congress and district maps", from: "unitedstates.github.io, census.gov, fec.gov", what: "who sits for each district, the district lines to 2024, and which districts were close", ...sched(true),
    keeps: "looked at every six hours; downloaded again when the member list is more than a week old", lastAt: m.at, lastText: m.at ? "" : "never downloaded", running: m.running, doing: "downloading",
    run: { special: "members", label: "Update now", tip: "Downloads the member list and any district lines not yet on disk, and shows its log at the top of Admin." } }; });
  add(() => ({ id: "watch-cands", group: FED, name: "Tracked federal candidates", from: "api.open.fec.gov", what: "new totals and newly stored gifts for the candidates you track", kind: "button", auto: null,
    keeps: "their new filings are looked for by the alert scan below; their totals are read when you press the button, here or on Federal races › Tracked candidates", lastText: "not recorded",
    run: post("/api/candidates/watchlist/refresh", {}, "Check for news", "Asks the FEC for each tracked candidate’s newest totals. It marks nothing as seen.") }));
  add(() => ({ id: "watch-donors", group: FED, name: "Tracked donors", from: "api.open.fec.gov", what: "new federal gifts by the donors you track", kind: "button", auto: null,
    keeps: "read when you press the button, here or on Donors", lastText: "not recorded", run: post("/api/donors/watchlist/refresh", {}, "Check for new gifts") }));
  add(() => { const t = c.tnAuto(), b = c.bulk.sched(); return { id: "alerts", group: FED, name: "Alert scan", from: "api.open.fec.gov and what is stored here", what: "new filings and outside spending for tracked candidates, and your standing searches", ...sched(t.enabled || b.enabled),
    keeps: [t.enabled && "runs inside the daily Tennessee check", b.enabled && "runs after each scheduled FEC load"].filter(Boolean).join("; ") || "runs inside the daily Tennessee check and after scheduled FEC loads, and both are switched off",
    lastAt: at("alertScanAt"), run: post("/api/alerts/scan", {}, "Scan now", "Looks for news now. It sends no email.") }; });

  // ---------------- Tennessee state ----------------
  const TN = "Tennessee: state government";
  add(() => { const t = c.tnAuto(), last = c.tnAutoLast(), every = Math.max(6, Number(t.everyHours) || 24); return { id: "tn-daily", group: TN, name: "Daily Tennessee check", from: "apps.tn.gov (Registry of Election Finance)", what: "the directory of candidates and PACs, new filings by the accounts you track, and the alerts they raise", ...sched(t.enabled),
    keeps: t.enabled ? `runs every ${every} hours` : "its schedule is switched off (switch it on under Tennessee › Candidates and PACs)", lastAt: last?.at || null, error: last && last.ok === false ? last.error || "the last check failed" : null, nextAt: t.enabled && last?.at ? last.at + every * HOUR : null, running: c.tnAutoRunning(), doing: "checking",
    run: post("/api/tn/auto/run", {}, "Check now", "Runs the whole daily check now. If alert email is on, news it finds goes into your alert email, as on a scheduled run.", { confirm: "Run the daily Tennessee check now? If alert email is switched on, any news it finds is sent to you, as on a scheduled run." }), page: { hash: "#/tennessee/directory", label: "Candidates and PACs" } }; });
  add(() => { const b = c.backfill(); return { id: "tn-reports", group: TN, name: "Registry reports of each account", from: "apps.tn.gov", what: "the filed reports and their gifts for candidates and PACs, account by account", kind: "button", auto: null,
    keeps: "a job you start; once started it goes on by itself, through restarts, until every account is read", lastAt: b.last?.at || null, error: first(b.last?.errors), running: b.running, doing: b.current ? `reading ${b.current}` : "reading",
    run: post("/api/tn/backfill/start", {}, "Load missing reports", "Reads the reports not yet on file, slowly, one account at a time.", { confirm: "Start reading the Registry reports that are not on file yet? It works slowly in the background and can take hours." }), page: { hash: "#/tennessee/directory", label: "Candidates and PACs" } }; });
  add(() => { const e = one("SELECT error FROM local_source WHERE sub = ?", c.STATE_LATE).error; return { id: "tn-late", group: TN, name: "State late reports", from: "becf-1123.app.tn.gov", what: "the short reports of large gifts in the last days before an election", ...sched(true),
    keeps: "checked about every six hours", lastAt: at("stateLateAt"), error: e || null, run: post("/api/tn/local/late/sync", {}, "Check now"), page: { hash: "#/tennessee/late", label: "Late money" } }; });
  add(() => { const t = c.bills.trackerStatus(); return { id: "bills-daily", group: TN, name: "Bills: what moved", from: "api.legiscan.com", what: "new bills and each bill’s latest step, while the legislature sits", ...sched(t.daily.on && t.key),
    keeps: !t.key ? "needs a LegiScan key, which is not set" : t.daily.on ? "once a day while a session sits" : "its daily check is switched off (switch it on in the Bill tracker)", lastAt: t.daily.at, error: t.daily.error || null, running: t.daily.running, doing: "looking for new bills",
    run: t.key ? post("/api/tn/bills/check", {}, "Look for new bills") : null, page: { hash: "#/tennessee/bills", label: "Bill tracker" } }; });
  add(() => { const s = c.bills.status(); return { id: "bills-weekly", group: TN, name: "Bills: text, sponsors and votes", from: "api.legiscan.com", what: "each session’s weekly file of bills and roll-call votes", ...sched(s.key),
    keeps: s.key ? "looked for each week, after the new file comes out on Sunday" : "needs a LegiScan key, which is not set", lastAt: s.checkedAt, nextAt: num(s.next), error: s.error || null, running: s.running, doing: s.session ? `loading ${s.session}` : "loading",
    run: s.key ? post("/api/tn/votes/load", {}, "Load the latest", "Loads the newest weekly file if it has not been read. It counts against LegiScan’s monthly allowance.", { confirm: "Load the newest LegiScan file now? It counts against LegiScan’s monthly allowance." }) : null, page: { hash: "#/tennessee/paid", label: "Donors the state pays" } }; });
  add(() => ({ id: "tn-lobby", group: TN, name: "Lobbyists and who hires them", from: "ilobbysearch.app.tn.gov", what: "this year’s registered lobbyists and their employers", kind: "button", auto: null,
    keeps: "read again when its page is opened and the copy is more than a week old; or press the button", lastAt: at("lobbySyncAt"), run: get("/api/tn/lobby?_refresh=1", "Read now"), page: { hash: "#/tennessee/lobby", label: "Lobbyists" } }));
  add(() => ({ id: "tn-leg", group: TN, name: "State legislators", from: "wapp.capitol.tn.gov", what: "the member directory of the General Assembly", kind: "button", auto: null,
    keeps: "read again when its page is opened and the copy is more than a week old; or press the button", lastAt: at("legSyncAt"), run: get("/api/tn/legislature?_refresh=1", "Read now", "Reads the member directory once, as opening the page does."), page: { hash: "#/tennessee/leg", label: "State legislators" } }));
  add(() => ({ id: "tn-contracts", group: TN, name: "State contracts", from: "data.tn.gov", what: "the Central Procurement Office’s list of active contracts", kind: "button", auto: null,
    keeps: "read again when its page is opened and the copy is more than a week old; or press the button", lastAt: at("tnContractAt"), run: get("/api/tn/state/contracts?_refresh=1", "Read now"), page: { hash: "#/tennessee/state", label: "State grants and contracts" } }));
  add(() => ({ id: "tn-incentives", group: TN, name: "State incentive grants", from: "tn.gov/ecd", what: "the economic development department’s list of grants to companies", kind: "button", auto: null,
    keeps: "read again when its page is opened and the copy is more than a week old; or press the button", lastAt: at("tnIncentiveAt"), run: get("/api/tn/state/incentives?_refresh=1", "Read now"), page: { hash: "#/tennessee/state", label: "State grants and contracts" } }));
  add(() => { const years = Object.values(json(set("tnPaymentYears"), {})), newest = Math.max(0, ...years.map((y) => Number(y?.at) || 0)); return { id: "tn-checkbook", group: TN, name: "State checkbook", from: "data.tn.gov", what: "what the state paid each vendor, by fiscal year", kind: "button", auto: null,
    keeps: "this year and last are read again when Donors the state pays is opened and the copy is more than a week old; or press the button", lastAt: newest || null, run: post("/api/tn/state/payments/load", {}, "Read now", "Reads this fiscal year and the last again. It takes a few minutes."), page: { hash: "#/tennessee/paid", label: "Donors the state pays" } }; });
  add(() => { const s = c.penalties.status(); return { id: "penalties", group: TN, name: "Penalties and late filers", from: "tn.gov, fec.gov", what: "the Registry’s minutes and lists, the FEC’s fines and cases, and the filing calendar", ...sched(on("penaltyAuto")),
    keeps: on("penaltyAuto") ? "a little each half hour; the lists weekly, the calendars monthly" : "its schedule is switched off", lastAt: s.lastRunAt, error: first(s.errors), running: s.running, doing: s.what,
    run: post("/api/tn/penalties/sync", {}, "Check now"), page: { hash: "#/tennessee/penalties", label: "Penalties" } }; });
  add(() => { const s = c.watchdog.status(); return { id: "watchdog", group: TN, name: "Comptroller’s audits and investigations", from: "comptroller.tn.gov", what: "the investigation reports and each county’s yearly audit summary", ...sched(s.on),
    keeps: s.on ? "a few reports each half hour; the lists weekly" : "its schedule is paused (resume it on its page)", lastAt: s.lastAt, error: first(s.errors), running: s.running, doing: s.what,
    run: post("/api/tn/watchdog/sync", {}, "Look now"), page: { hash: "#/tennessee/watchdog", label: "Audits and investigations" } }; });
  add(() => { const n = one("SELECT COUNT(DISTINCT election) n FROM tn_result").n || 0, up = Object.values(json(set("tnResultFiles"), {})), newest = Math.max(0, ...up.map((u) => Number(u?.at) || 0)); return { id: "tn-sos", group: TN, name: "Secretary of State: results by precinct", from: "sos.tn.gov", what: "the official count of state and federal races, by county", kind: "upload", auto: null,
    keeps: "you download the state’s spreadsheet and upload it under Election results below; the upload is checked and shown before it is saved", lastAt: newest || null, lastText: `${n} election${n === 1 ? "" : "s"} on file, none uploaded yet`,
    run: { special: "scroll", target: "state-file", label: "Download and upload", tip: "Goes to the link to the state’s file and the upload, further down this panel." }, page: { hash: "#/tennessee/results", label: "Election results" },
    note: "The state’s servers turn programs away, so the app asks them for nothing: no page reads the state’s site by itself any more." }; });

  // ---------------- Counties ----------------
  const CO = "Tennessee: counties";
  add(() => { const s = c.local.state, r = one("SELECT MAX(synced_at) at, SUM(COALESCE(error, '') != '') bad, COUNT(*) n FROM local_source WHERE customer_id != ''"), begun = at("localSyncAt"); return { id: "local-portals", group: CO, name: "County campaign reports", from: "easyvotecampaignfinance.com (the counties’ vendor)", what: "the list of filers and reports for each county that uses the vendor’s site", ...sched(!!begun),
    keeps: begun ? "each county is read again once a week" : "starts once County and city campaigns has been opened for the first time", lastAt: r.at || null, error: r.bad ? `${r.bad} of ${r.n} counties could not be read last time` : null, running: s.running, doing: s.current ? `reading ${s.current}` : "reading",
    run: post("/api/tn/local/sync", {}, "Read all again"), page: { hash: "#/tennessee/local", label: "County and city campaigns" } }; });
  add(() => { const s = c.local.sites.status(), last = Math.max(0, ...s.sites.map((x) => Number(x.checkedAt) || 0)), bad = s.sites.filter((x) => x.error); return { id: "local-sites", group: CO, name: "County election commissions’ own sites", from: s.sites.map((x) => x.county).join(", "), what: "campaign reports the county posts on its own site", ...sched(!s.paused),
    keeps: s.paused ? "paused (resume it on its page)" : "a few pages every twenty minutes; each list again weekly", lastAt: last || null, error: bad.length ? `${bad.map((x) => x.county).join(", ")}: ${bad[0].error}` : null, running: s.running, doing: s.current ? `reading ${s.current}` : "reading",
    run: post("/api/tn/local/sites/sync", {}, "Look now"), page: { hash: "#/tennessee/local", label: "County and city campaigns" } }; });
  add(() => { const r = json(set("localReaderAuto"), {}); return { id: "local-reader", group: CO, name: "Reading of the county reports", from: "the local model, on this machine", what: "turns the stored report files into gifts and payments", ...sched(r.enabled),
    keeps: r.enabled ? "reads what is waiting during its set hours" : "automatic reading is switched off; a report you ask for is still read", lastText: "see PDF reading, at the top of Admin", run: null, page: { hash: "#/tennessee/local", label: "County and city campaigns" } }; });
  add(() => { const s = c.interests.status(); return { id: "interests", group: CO, name: "Local officials’ statements of interests", from: "conflict.app.tn.gov", what: "the statements local officials file with the Ethics Commission, for all 95 counties", ...sched(s.on),
    keeps: s.on ? "a few counties every twenty minutes; each county’s list weekly while its year is open" : "its schedule is paused (resume it on its page)", lastAt: s.lastRunAt, error: first(s.errors), running: s.running, doing: s.what,
    run: post("/api/tn/interests/local/sync", {}, "Check now"), page: { hash: "#/tennessee/interests", label: "Officials’ interests" } }; });
  add(() => ({ id: "records-contacts", group: CO, name: "County election offices’ contacts", from: "tnsos.org", what: "the state’s list of each county’s administrator of elections", kind: "button", auto: null,
    keeps: "read once when Records requests was first opened; again when you press the button", lastAt: at("recordsContactsAt"), run: post("/api/tn/records/contacts/refresh", {}, "Read the list again"), page: { hash: "#/tennessee/records", label: "Records requests" } }));

  // ---------------- Election results ----------------
  add(() => { const s = c.results.status(); return { id: "results", group: "Election results", name: "Vote results", from: "callthemap.com, fec.gov, county election commissions, census.gov", what: "every federal race’s result, Tennessee’s by county, the county reports on the list, campaign money for the cycle, and the 2026 district lines", ...sched(true),
    keeps: `read ${s.every}`, lastAt: s.lastRunAt, error: first(s.errors), nextAt: s.next, running: s.running, doing: s.what,
    run: post("/api/results/refresh", {}, "Read vote results now", "Looks for each general election from 2026 to the one now due, so the next election is picked up by the same button."), note: first(s.notes) || "" }; });

  // ---------------- Read when a page asks ----------------
  const ASK = "Read when a page asks";
  const asked = (id, name, from, what) => add(() => ({ id, group: ASK, name, from, what, kind: "asked", auto: null, keeps: "read from the source each time a page needs it and kept for a while; a page’s own Refresh button asks again", lastText: "as pages are opened", run: null }));
  asked("fec-lookups", "FEC lookups", "api.open.fec.gov", "a race’s candidates, a committee’s totals, donors and payments");
  asked("tn-lookups", "Registry lookups", "apps.tn.gov", "one account’s reports and ledgers, and the Registry’s search lists");
  asked("other-lookups", "Other lookups", "usaspending.gov, projects.propublica.org, conflict.app.tn.gov, wapp.capitol.tn.gov, wikipedia.org, news.google.com", "federal awards, a nonprofit’s tax returns, a state official’s statement of interests, a bill’s vote page, and background for a dossier");
  add(() => ({ id: "zip-county", group: ASK, name: "ZIP codes to counties", from: "census.gov", what: "which county each Tennessee ZIP code lies in", kind: "once", auto: null, keeps: "read once and kept: the file is the 2020 census’s and does not change", lastText: set("tnZipCounty") ? "on file" : "read the first time a page needs it", run: null }));
  return rows;
}

// How the reading of PDFs stands, every queue in one answer: what is read, waiting and failed, when the last
// one finished, how many finished in the last day, and whether the reader is moving. It only counts what is
// stored and asks the reader how it stands: it changes no queue, order or setting.
export function readingStatus(ctx, now = Date.now()) {
  const { db, STATE_LATE = "statelate" } = ctx, day = now - DAY;
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const one = (sql, ...a) => db.prepare(sql).get(...a) || {}, n = (v) => Number(v) || 0;
  const queues = [];
  let reader = null, campaigns = null;
  if (has("local_doc")) {
    // county and city campaign reports that came as paper (a report filed online needs no reading)
    const c = one(`SELECT SUM(extract_status = 'done') read, SUM(extract_status IN ('none','reading')) waiting, SUM(extract_status = 'failed') failed,
        MAX(CASE WHEN extract_status = 'done' THEN extracted_at END) lastAt, SUM(extract_status = 'done' AND extracted_at > ?) day, SUM(extract_status = 'done' AND extracted_at > ?) hour, SUM(first_seen > ?) arrived
      FROM local_doc WHERE kind IN ('cfd','interim') AND efiled = 0 AND sub != ?`, day, now - 3_600_000, day, STATE_LATE);
    let r = null;
    try { r = ctx.local?.reading?.() || null; } catch { r = null; }
    const p = r?.progress || null, waiting = n(c.waiting);
    // moving: a report is open now, or one finished in the last half hour
    const moving = !!(r?.running && r.current) || (n(c.lastAt) > now - 30 * 60_000 && !!r?.running);
    const why = !waiting ? "" : moving ? "" : r?.modelDown ? `the model is not answering: ${r.modelDown}` : r?.waitingFor ? `it is waiting for ${r.waitingFor}` : r && !r.autoCfg?.enabled ? "reading in the background is switched off" : r && !r.inHours ? "it is outside the hours set for reading" : r?.running ? "it is between reports" : "the reader is not running; it starts by itself a few minutes after a restart";
    reader = r ? { running: !!r.running, current: r.current?.name || "", auto: !!r.autoCfg?.enabled, inHours: !!r.inHours, modelDown: r.modelDown || null, note: r.note || null } : null;
    campaigns = { id: "campaigns", name: "County and city campaign reports on paper", read: n(c.read), waiting, failed: n(c.failed), lastAt: c.lastAt || null, day: n(c.day), hour: n(c.hour), arrived: n(c.arrived),
      moving, why, perDay: p?.perDay ?? null, doneAt: waiting && p?.doneAt ? p.doneAt : null, page: { hash: "#/tennessee/local", label: "County and city campaigns › Counties and reader" } };
    queues.push(campaigns);
    const s = one("SELECT COUNT(*) total, SUM(extract_status = 'done') read, SUM(extract_status IN ('none','reading')) waiting, SUM(extract_status = 'failed') failed, MAX(extracted_at) lastAt, SUM(extract_status = 'done' AND extracted_at > ?) day FROM local_doc WHERE sub = ?", day, STATE_LATE);
    if (n(s.total)) queues.push({ id: "state-late", name: "State late reports", read: n(s.read), waiting: n(s.waiting), failed: n(s.failed), lastAt: s.lastAt || null, day: n(s.day), page: { hash: "#/tennessee/late", label: "Late money" } });
  }
  if (has("tn_investigation")) { const s = one("SELECT SUM(read_at IS NOT NULL AND error IS NULL) read, SUM(read_at IS NULL AND error IS NULL) waiting, SUM(error IS NOT NULL) failed, MAX(read_at) lastAt, SUM(read_at > ? AND error IS NULL) day FROM tn_investigation", day);
    queues.push({ id: "investigations", name: "Comptroller investigation reports", read: n(s.read), waiting: n(s.waiting), failed: n(s.failed), lastAt: s.lastAt || null, day: n(s.day), page: { hash: "#/tennessee/watchdog", label: "Audits and investigations" } }); }
  if (has("tn_audit")) { const s = one("SELECT SUM(error IS NULL) read, SUM(error IS NOT NULL) failed, MAX(checked_at) lastAt FROM tn_audit");
    queues.push({ id: "audits", name: "County audit summaries", read: n(s.read), waiting: 0, failed: n(s.failed), failedWord: "not posted by the Comptroller", lastAt: s.lastAt || null, day: null, page: { hash: "#/tennessee/watchdog", label: "Audits and investigations" } }); }
  if (has("tn_interest")) { const s = one("SELECT SUM(read_at IS NOT NULL) read, SUM(read_at IS NULL AND error IS NULL) waiting, SUM(read_at IS NULL AND error IS NOT NULL) failed, MAX(read_at) lastAt, SUM(read_at > ?) day FROM tn_interest", day);
    queues.push({ id: "interests", name: "Officials’ statements of interests", read: n(s.read), waiting: n(s.waiting), failed: n(s.failed), lastAt: s.lastAt || null, day: n(s.day), page: { hash: "#/tennessee/interests", label: "Officials’ interests" } }); }
  if (has("el_county_doc")) { const s = one("SELECT SUM(error IS NULL AND read_at IS NOT NULL) read, SUM(read_at IS NULL AND error IS NULL) waiting, SUM(error IS NOT NULL) failed, MAX(read_at) lastAt FROM el_county_doc");
    queues.push({ id: "results", name: "County election results reports", read: n(s.read), waiting: n(s.waiting), failed: n(s.failed), lastAt: s.lastAt || null, day: null, page: null }); }
  const held = has("local_item") ? { entries: n(one("SELECT COUNT(*) n FROM local_item WHERE review = 'pending'").n), reports: has("local_doc") ? n(one("SELECT COUNT(*) n FROM local_doc WHERE needs_review = 1").n) : 0 } : null;
  return { checkedAt: now, reader, queues, held };
}

export function registerSources(app, ctx) {
  app.get("/api/admin/data-sources", (_req, res) => res.json({ checkedAt: Date.now(), sources: listSources(ctx) }));
  app.get("/api/admin/reading", (_req, res) => res.json(readingStatus(ctx)));
}
export { DAY };
