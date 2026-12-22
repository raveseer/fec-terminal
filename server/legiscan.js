// The app's only way to LegiScan, so that its rules for a free key are kept in one place:
//  - 10,000 requests a month and about 2 a second: counted before each is sent, at most one a second,
//    and the app stops itself at CAP, far above what it needs, in case of a mistake.
//  - The list of files changes on Sundays (5 am Eastern): asked for once after each Sunday noon, kept,
//    and reused until the next.
//  - Never the same file twice (session_id + dataset_hash; a key can be suspended for it): each ZIP is
//    kept in data/legiscan before it is read, so a failed load starts again from the copy on disk.
//  - The status of every answer is checked. A refusal rests the key for a day, no answer for an hour.
// The weekly files carry everything: getDatasetList and getDataset bring every bill, roll call and member
// of a session in one request. Between Sundays, while a session sits, three more are used, each no more
// often than LegiScan's own interval for it: getMasterList (1 hour; the app asks once a day) for the bills
// filed and moved since the file, getBill (3 hours) only for a bill the reader follows whose change_hash
// moved, and getRollCall (never changes: asked once) for a new vote on such a bill. Anything else added
// here must keep LegiScan's interval too (getPerson a week; texts never change). The website itself must
// not be read by programs.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { entries } from "./xlsx.js";

const HOUR = 3_600_000, DAY = 24 * HOUR, API = "https://api.legiscan.com/", ZONE = "America/New_York";
export const LIMIT = 10_000, CAP = 500;

const clock = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "short", hour: "2-digit", hourCycle: "h23" });
const isSundayNoon = (t) => { const p = Object.fromEntries(clock.formatToParts(t).map((x) => [x.type, x.value])); return p.weekday === "Sun" && p.hour === "12"; };
// the latest Sunday noon, Eastern, at or before t; noon leaves the 5 am files time to appear
export function filesSince(t) { let h = Math.floor(t / HOUR) * HOUR; while (!isSundayNoon(h)) h -= HOUR; return h; }
const monthOf = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit" }).format(t);
const said = (t) => new Intl.DateTimeFormat("en-US", { timeZone: process.env.LOCAL_TZ || ZONE, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(t);
const stopped = (message) => Object.assign(new Error(message), { stop: true }); // ask nothing more this time
const readable = (zip) => { try { return [...entries(zip).keys()].some((n) => /\.json$/i.test(n)); } catch { return false; } };

export function createLegiScan({ db, dir, key, settingGet, settingSet, fetcher = fetch, now = Date.now, gap = 1000, cap = CAP }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ls_ask (month TEXT NOT NULL, op TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (month, op));
    CREATE TABLE IF NOT EXISTS ls_file (session_id INTEGER NOT NULL, hash TEXT NOT NULL, got INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (session_id, hash));
    CREATE TABLE IF NOT EXISTS ls_asked (op TEXT NOT NULL, id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (op, id));`);
  const saved = (name) => { try { return JSON.parse(settingGet(name) || "null"); } catch { return null; } };
  const used = () => db.prepare("SELECT COALESCE(SUM(n), 0) n FROM ls_ask WHERE month = ?").get(monthOf(now())).n;
  // a fault belongs to the key it happened with, so a corrected key is tried at once
  const mark = () => crypto.createHash("sha256").update(key()).digest("hex").slice(0, 8);
  const fault = () => { const f = saved("lsFault"); return f && f.key === mark() ? f : null; };
  const setFault = (why, wait = 0) => { const at = now(); settingSet("lsFault", JSON.stringify({ at, until: at + wait, why, key: mark() })); };
  const clearFault = () => settingSet("lsFault", "");

  let last = -Infinity;
  async function request(op, params) {
    const k = key(), f = fault();
    const rest = (why, wait) => { const text = `${why.split(k).join("(key)")} The app can ask again after ${said(now() + wait)}.`; setFault(text, wait); return stopped(text); }; // the key is part of the address: never let it reach a log or the page
    if (!k) throw stopped("There is no LegiScan key.");
    if (f && now() < f.until) throw stopped(f.why);
    if (used() >= cap) throw stopped(`The app has made ${cap} LegiScan requests this month, its own limit, and will ask again next month.`);
    const pause = last + gap - performance.now();
    if (pause > 0) await new Promise((r) => setTimeout(r, pause));
    last = performance.now();
    db.prepare("INSERT INTO ls_ask VALUES (?, ?, 1) ON CONFLICT (month, op) DO UPDATE SET n = n + 1").run(monthOf(now()), op);
    let r, d;
    try { r = await fetcher(`${API}?${new URLSearchParams({ key: k, op, ...params })}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(300_000) }); if (r.ok) d = await r.json(); } catch (e) { throw rest(`LegiScan could not be read: ${String(e.message || e).replace(/\.$/, "")}.`, HOUR); }
    if (!r.ok) throw rest(`LegiScan answered HTTP ${r.status}.`, r.status >= 500 ? HOUR : DAY);
    if (d?.status !== "OK") throw rest(`LegiScan refused the request: ${String(d?.alert?.message || "no reason given").replace(/\.$/, "")}.`, DAY);
    return d;
  }

  const listed = () => saved("lsList");
  const current = () => (listed()?.at || 0) >= filesSince(now());
  async function sessions() {
    if (current()) return listed().sessions;
    const list = (await request("getDatasetList", { state: "TN" })).datasetlist || [];
    if (!list.length) { setFault("LegiScan listed no Tennessee sessions.", DAY); throw stopped("LegiScan listed no Tennessee sessions."); }
    const keep = list.map((s) => ({ session_id: Number(s.session_id), session_name: s.session_name || "", year_start: Number(s.year_start) || 0, year_end: Number(s.year_end) || 0, special: Number(s.special) || 0, dataset_hash: String(s.dataset_hash || ""), dataset_date: s.dataset_date || "", access_key: s.access_key || "" }));
    settingSet("lsList", JSON.stringify({ at: now(), sessions: keep }));
    return keep;
  }

  const fileOf = (s) => `${s.session_id}-${s.dataset_hash.replace(/\W/g, "")}.zip`;
  async function dataset(s) {
    const file = path.join(dir, fileOf(s));
    const onDisk = await fs.promises.readFile(file).catch(() => null);
    if (onDisk && readable(onDisk)) return onDisk;
    // a file that arrives damaged may be fetched once more, then not for a week
    const was = db.prepare("SELECT got, at FROM ls_file WHERE session_id = ? AND hash = ?").get(s.session_id, s.dataset_hash), got = was && now() - was.at < 7 * DAY ? was.got : 0;
    if (got >= 2) throw new Error(`LegiScan's file for ${s.session_name} arrived damaged twice, so the app is leaving it for a week.`);
    const unsaved = (e) => { const text = `The app could not save LegiScan's files (${e.code || e.message}), so it asked for no more.`; setFault(text); return stopped(text); };
    await fs.promises.mkdir(dir, { recursive: true }).catch((e) => { throw unsaved(e); });
    const d = (await request("getDataset", { id: s.session_id, access_key: s.access_key })).dataset;
    db.prepare("INSERT OR REPLACE INTO ls_file VALUES (?, ?, ?, ?)").run(s.session_id, s.dataset_hash, got + 1, now());
    const zip = Buffer.from(String(d?.zip || ""), "base64");
    if (!readable(zip)) throw new Error(`LegiScan's file for ${s.session_name} arrived damaged.`);
    try { await fs.promises.writeFile(`${file}.part`, zip); await fs.promises.rename(`${file}.part`, file); } catch (e) { throw unsaved(e); }
    return zip;
  }
  // once a session's new file is loaded, its older one is not needed
  async function dropOlder(s) {
    for (const n of await fs.promises.readdir(dir).catch(() => [])) if (n.startsWith(`${s.session_id}-`) && n !== fileOf(s)) await fs.promises.rm(path.join(dir, n), { force: true });
  }
  // between the weekly files: each of these keeps LegiScan's interval for it, and returns null when it is too soon
  const due = (op, id, every) => now() - (db.prepare("SELECT at FROM ls_asked WHERE op = ? AND id = ?").get(op, Number(id))?.at || 0) >= every;
  const note = (op, id) => db.prepare("INSERT OR REPLACE INTO ls_asked VALUES (?, ?, ?)").run(op, Number(id), now());
  async function masterList(sessionId) {
    if (!due("getMasterList", sessionId, HOUR)) return null;
    const d = await request("getMasterList", { id: sessionId });
    note("getMasterList", sessionId);
    return Object.values(d.masterlist || {}).filter((b) => b && b.bill_id);
  }
  async function bill(id) {
    if (!due("getBill", id, 3 * HOUR)) return null;
    const d = await request("getBill", { id });
    note("getBill", id);
    return d.bill || null;
  }
  async function rollCall(id) {
    if (!due("getRollCall", id, 365 * DAY)) return null;
    const d = await request("getRollCall", { id });
    note("getRollCall", id);
    return d.roll_call || null;
  }
  return { sessions, dataset, dropOlder, listed, current, fault, setFault, clearFault, used, cap, masterList, bill, rollCall, next: () => filesSince(filesSince(now()) + 7.5 * DAY) };
}
