// The weekly brief: one plain email a week about the people, races, counties and bills the reader follows.
//
//   New money      what the bell collected in the week (new filings, outside spending, a tracked donor's new
//                  recipients, saved searches), and the county reports that came in for followed candidates,
//                  followed races and the home counties
//   Late reports   the short reports filed in the last days before an election (county and state), and
//                  followed accounts the Registry lists as not having filed
//   Penalties      matters in Registry minutes read this week that name someone followed
//   Bill moves     each new step of a followed bill
//
// It goes through the app's existing mail settings (server/mail.js) to the address the app already writes to,
// once a week at a set day and hour. The same text can be read on the preview page first, and the brief can
// be switched off there. Nothing else is sent, and it is sent to no one else.
const DAY = 86_400_000, HOUR = 3_600_000;
const ZONE = () => process.env.LOCAL_TZ || "America/New_York";
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
const many = (n, w, ws = `${w}s`) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? w : ws}`;
const dayText = (t) => new Intl.DateTimeFormat("en-US", { timeZone: ZONE(), weekday: "short", month: "short", day: "numeric" }).format(t);
const nameKey = (s) => String(s || "").toUpperCase().replace(/[^A-Z ,]/g, " ").split(/[ ,]+/).filter((w) => w.length > 1 && !["JR", "SR", "II", "III", "FOR", "THE", "OF", "COMMITTEE", "TO", "ELECT", "FRIENDS", "CAMPAIGN"].includes(w));
// does a row's name carry every word of a followed name? ("RIVERS, DANA Q" and "Dana Rivers for Senate" both do)
export const sameName = (followed, other) => { const a = nameKey(followed), b = new Set(nameKey(other)); return a.length >= 2 && a.every((w) => b.has(w)); };

// the latest time at or before `t` that falls on that weekday and hour, in the app's own time zone
export function lastSlot(t, weekday, hour, zone = ZONE()) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "2-digit", hourCycle: "h23" });
  let h = Math.floor(t / HOUR) * HOUR;
  for (let i = 0; i < 24 * 8; i++, h -= HOUR) { const p = Object.fromEntries(f.formatToParts(h).map((x) => [x.type, x.value])); if (WEEKDAYS[weekday].startsWith(p.weekday) && Number(p.hour) === hour) return h; }
  return h;
}

export function createBrief({ db, settingGet, settingSet, following, bills = null, mailConfig, sendMail, alertAdd = () => 0, appUrl = () => process.env.APP_URL || "http://localhost:3210", now = Date.now }) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const cfg = () => ({ on: settingGet("briefOn") !== "off", weekday: Math.min(6, Math.max(0, Number(settingGet("briefDay") ?? 1) || 0)), hour: Math.min(23, Math.max(0, Number(settingGet("briefHour") ?? 7) || 0)) });
  const sentAt = () => Number(settingGet("briefSentAt")) || 0;
  // the brief covers weeks from the day it was first set up (or switched back on): a day and hour that had
  // already passed by then is not made up for
  if (!settingGet("briefStart")) settingSet("briefStart", String(now()));
  const startAt = () => Number(settingGet("briefStart")) || 0, floor = () => Math.max(sentAt(), startAt());

  // everything the brief says, for the time between `since` and now: { subject, sections, text, empty }
  function compose({ since = null } = {}) {
    const until = now(), from = since ?? (sentAt() || until - 7 * DAY), f = following(), link = (hash) => `${appUrl()}/${hash}`;
    const people = [...(f.federal || []).map((x) => x.name), ...(f.state || []).map((x) => x.name), ...(f.localFilers || []).map((x) => x.name)].filter(Boolean);
    const counties = [...new Set([...(f.homeCounties || []), ...(f.localRaces || []).map((r) => r.county), ...(f.localFilers || []).map((r) => r.county)].filter(Boolean))];
    const followsNothing = !people.length && !counties.length && !(f.donors || []).length && !(f.bills || []).length;
    const mine = (name) => people.some((p) => sameName(p, name));
    const sections = [];

    // ---- new money ----
    const money = [];
    let registered = 0; // notices of new state registrations are about nobody followed: counted, not listed
    if (has("alert_feed")) for (const a of db.prepare("SELECT kind, subject, detail FROM alert_feed WHERE at > ? AND at <= ? AND kind IN ('filing','ie','pac','search','tn') ORDER BY at").all(from, until)) { if (a.kind === "tn") registered++; else money.push(`${a.subject}: ${String(a.detail || "").replace(/^⚠\s*/, "")}`); }
    if (has("local_doc") && has("local_filer")) {
      const subs = new Set((f.homeSubs || [])), filers = new Set((f.localFilers || []).map((x) => x.filerId)), races = (f.localRaces || []);
      const rows = db.prepare(`SELECT d.doc_id id, d.name report, d.kind, d.submitted, d.totals, d.extract_status st, d.sub, f.filer_id filerId, f.display filer, f.office, f.county FROM local_doc d JOIN local_filer f ON f.filer_id = d.filer_id
        WHERE d.first_seen > ? AND d.first_seen <= ? AND d.kind = 'cfd' ORDER BY d.submitted DESC`).all(from, until)
        .filter((r) => subs.has(r.sub) || filers.has(r.filerId) || races.some((x) => x.sub === r.sub && x.office && String(r.office || "").toUpperCase().replace(/\s+/g, " ").trim() === x.office));
      for (const r of rows.slice(0, 25)) { let t = null; try { t = r.totals ? JSON.parse(r.totals) : null; } catch { /* unread */ } money.push(`${r.filer}${r.office ? ` (${r.office}, ${r.county} County)` : ` (${r.county} County)`}: ${r.report || "report"} filed ${r.submitted || "recently"}${t?.receipts != null ? `, receipts ${usd(t.receipts)}, spent ${usd(t.disbursements || 0)}` : r.st === "done" ? "" : ", not read yet"}`); }
      if (rows.length > 25) money.push(`…and ${many(rows.length - 25, "more county report")}.`);
    }
    sections.push({ id: "money", title: "New money", lines: money, none: "No new filing or gift for anyone you follow.", extra: registered ? `${many(registered, "notice")} of candidates and PACs newly registered with the state ${registered === 1 ? "is" : "are"} under the bell.` : "", href: link("#/tennessee/local") });

    // ---- late reports ----
    const late = [];
    if (has("local_doc")) {
      const subs = new Set(f.homeSubs || []);
      for (const r of db.prepare(`SELECT d.doc_id id, d.name, d.submitted, d.sub, f.display filer, f.office, f.county, (SELECT COALESCE(SUM(amount), 0) FROM local_item i WHERE i.doc_id = d.doc_id AND i.kind IN ('contribution','inkind','loan') AND i.review != 'rejected') amount, (SELECT COUNT(*) FROM local_item i WHERE i.doc_id = d.doc_id) n
          FROM local_doc d LEFT JOIN local_filer f ON f.filer_id = d.filer_id WHERE d.first_seen > ? AND d.first_seen <= ? AND d.kind = 'interim' ORDER BY d.submitted DESC`).all(from, until)) {
        const state = r.sub === "state-late", who = state ? r.name : r.filer;
        if (state ? !mine(who) : !(subs.has(r.sub) || counties.includes(r.county) || mine(who))) continue;
        late.push(`${who}${state ? " (state late report)" : `${r.office ? `, ${r.office}` : ""} (${r.county} County)`}: late report filed ${r.submitted || "recently"}${r.n ? `, ${usd(r.amount)} in ${many(r.n, "late gift or loan", "late gifts or loans")}` : ", not read yet"}`);
      }
    }
    if (has("tn_delinquent")) for (const r of db.prepare("SELECT kind, year, report, name FROM tn_delinquent WHERE first_seen > ? AND first_seen <= ?").all(from, until)) if (mine(r.name)) late.push(`${r.name}: on the Registry’s list of ${r.kind === "pac" ? "PACs" : "candidates"} that have not filed the ${r.report} (${r.year})`);
    sections.push({ id: "late", title: "Late reports", lines: late.slice(0, 30), none: "No late report from the counties and people you follow.", href: link("#/tennessee/late") });

    // ---- penalties ----
    const pen = [];
    let others = 0;
    if (has("tn_penalty") && has("tn_minutes")) for (const r of db.prepare("SELECT p.name, p.meeting, p.kind, p.amount, p.cases FROM tn_penalty p JOIN tn_minutes m ON m.url = p.url WHERE m.fetched_at > ? AND m.fetched_at <= ? ORDER BY p.meeting DESC").all(from, until)) {
      if (mine(r.name)) pen.push(`${r.name}: ${r.kind}${r.amount != null ? `, ${usd(r.amount)}` : ""} at the Registry’s ${r.meeting || "recent"} meeting${r.cases ? ` (case ${r.cases})` : ""}`); else others++;
    }
    sections.push({ id: "penalties", title: "Penalties", lines: pen.slice(0, 20), none: "No Registry matter names anyone you follow.", extra: others ? `${many(others, "other matter")} ${others === 1 ? "was" : "were"} in the minutes read this week.` : "", href: link("#/tennessee/penalties") });

    // ---- bill moves ----
    const moves = [], byBill = new Map();
    for (const m of bills?.movesSince(from) || []) (byBill.get(m.number) || byBill.set(m.number, { title: m.title, id: m.id, steps: [] }).get(m.number)).steps.push(m);
    for (const [number, b] of byBill) { moves.push(`${number} (${String(b.title || "").slice(0, 90)}):`); for (const s of b.steps.slice(-6)) moves.push(`    ${s.date || ""}  ${s.action}`); }
    const filed = bills?.newBillsSince(from) || 0;
    sections.push({ id: "bills", title: "Bill moves", lines: moves, none: (f.bills || []).length ? "No new step on the bills you follow." : "You follow no bill yet.", extra: filed ? `${many(filed, "bill")} ${filed === 1 ? "was" : "were"} filed or moved in the session this week.` : "", href: link("#/tennessee/bills") });

    const count = sections.reduce((a, s) => a + s.lines.filter((l) => !l.startsWith("    ")).length, 0);
    const subject = `Records Terminal weekly brief: ${count ? many(count, "item") : "nothing new"} (${dayText(from)} to ${dayText(until)})`;
    const follows = followsNothing ? "You follow no one yet: press Follow on a candidate, a county race or a bill, and it will be covered here."
      : `You follow ${[people.length && many(people.length, "candidate or committee", "candidates and committees"), (f.localRaces || []).length && many(f.localRaces.length, "county race"), counties.length && `${many(counties.length, "county", "counties")} (${counties.slice(0, 6).join(", ")}${counties.length > 6 ? "…" : ""})`, (f.donors || []).length && many(f.donors.length, "donor"), (f.bills || []).length && many(f.bills.length, "bill")].filter(Boolean).join(", ")}.`;
    const text = [`Weekly brief, ${dayText(from)} to ${dayText(until)}`, follows, "",
      ...sections.flatMap((s) => [s.title.toUpperCase(), ...(s.lines.length ? s.lines.map((l) => (l.startsWith("    ") ? l : `- ${l}`)) : [`- ${s.none}`]), ...(s.extra ? [`  ${s.extra}`] : []), `  ${s.href}`, ""]),
      `Preview or switch off: ${link("#/tennessee/brief")}`, "Sent by your Records Terminal to the address it already uses. It sends this once a week and nothing else."].join("\n");
    return { subject, from, until, follows, sections, text, count, empty: !count };
  }

  const nextAt = () => { const c = cfg(), last = lastSlot(now(), c.weekday, c.hour); return last > floor() && now() - last < 3 * DAY ? last : lastSlot(now() + 7 * DAY, c.weekday, c.hour); };
  function status() { const c = cfg(), m = mailConfig(); return { ...c, day: WEEKDAYS[c.weekday], ready: !!m.ready, missing: m.missing || [], problem: m.problem || null, recipients: (m.to || []).length, sentAt: sentAt() || null, nextAt: c.on && m.ready ? nextAt() : null, lastError: settingGet("briefError") || null, zone: ZONE() }; }

  // send it now: { sent, subject } or throws with the mail server's reason
  async function send({ scheduled = false } = {}) {
    const m = mailConfig();
    if (!m.ready) throw new Error("Email is not set up. Fill in the SMTP lines in .env, then restart the app.");
    const b = compose();
    await sendMail(m, { subject: b.subject, text: b.text });
    settingSet("briefSentAt", String(now())); settingSet("briefError", "");
    console.log(`[brief] sent${scheduled ? " on schedule" : " by hand"}: ${b.count} item${b.count === 1 ? "" : "s"}`);
    return { sent: true, subject: b.subject, count: b.count };
  }
  // the timer: once the week's day and hour have come, and only when it is switched on and mail is set up
  let busy = false;
  async function tick() {
    const c = cfg();
    if (busy || !c.on || !mailConfig().ready) return false;
    const slot = lastSlot(now(), c.weekday, c.hour);
    if (slot <= floor() || now() - slot > 3 * DAY) return false; // already sent for this week, set up after it, or the app was away too long: wait for the next
    if (now() - (Number(settingGet("briefTriedAt")) || 0) < 2 * HOUR) return false;
    busy = true; settingSet("briefTriedAt", String(now()));
    try { await send({ scheduled: true }); return true; }
    catch (e) { settingSet("briefError", e.message); console.warn("[brief]", e.message); alertAdd([{ kind: "system", subject: "The weekly brief could not be sent", detail: e.message, ref: `brief-fail:${new Date(slot).toISOString().slice(0, 10)}` }]); return false; }
    finally { busy = false; }
  }
  return { compose, status, send, tick, cfg };
}

export function registerBrief(app, deps) {
  const brief = createBrief(deps), { settingSet, background = true } = deps;
  const fail = (res, code, message) => res.status(code).json({ error: { message } });
  app.get("/api/brief", (_req, res) => { const b = brief.compose(); res.json({ status: brief.status(), subject: b.subject, from: b.from, until: b.until, follows: b.follows, sections: b.sections, text: b.text, count: b.count }); });
  app.post("/api/brief", (req, res) => {
    const b = req.body || {};
    if (typeof b.on === "boolean") { if (b.on && !brief.cfg().on) settingSet("briefStart", String((deps.now || Date.now)())); settingSet("briefOn", b.on ? "on" : "off"); }
    if (b.weekday != null) { if (!(Number(b.weekday) >= 0 && Number(b.weekday) <= 6)) return fail(res, 400, "The day must be 0 (Sunday) to 6 (Saturday)."); settingSet("briefDay", String(Math.floor(Number(b.weekday)))); }
    if (b.hour != null) { if (!(Number(b.hour) >= 0 && Number(b.hour) <= 23)) return fail(res, 400, "The hour must be 0 to 23."); settingSet("briefHour", String(Math.floor(Number(b.hour)))); }
    return res.json({ status: brief.status() });
  });
  app.post("/api/brief/send", async (_req, res) => { try { res.json({ ...(await brief.send()), status: brief.status() }); } catch (e) { fail(res, 502, `The brief was not sent: ${e.message}`); } });
  if (background) { setTimeout(() => brief.tick().catch(() => {}), 240_000).unref(); setInterval(() => brief.tick().catch(() => {}), 10 * 60_000).unref(); }
  return brief;
}
