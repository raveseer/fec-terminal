// Looks after the store: a full integrity check every night, then the backup, and once a week a
// test restore — the newest backup is copied aside and the app is started on the copy, because a
// backup nobody has opened is only a hope. Trouble goes to the alert feed and, when the SMTP
// settings are filled in, to email.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mailConfig, sendMail } from "./mail.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOUR = 3_600_000;

export const hourAt = (t = Date.now()) => Number(new Intl.DateTimeFormat("en-US", { timeZone: process.env.LOCAL_TZ || "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(t)));

// the hour of the night for the check, the backup and the test restore (UPKEEP_HOUR, default 3 am)
export const nightHour = (() => { const v = String(process.env.UPKEEP_HOUR ?? "").trim(), n = Number(v); return v !== "" && n >= 0 && n <= 23 ? Math.floor(n) : 3; })();

// Is a job due? With `atHour`, a daily-or-slower job waits for that hour of the night, and runs at
// any hour once it is half a day late (the machine was asleep or off at the time).
export function jobDue({ now, lastAt, everyHours, atHour = null, hourNow }) {
  const age = (now - (lastAt || 0)) / HOUR;
  if (atHour == null || everyHours < 24) return age >= everyHours;
  return age >= everyHours + 12 || (hourNow === atHour && age >= everyHours - 12);
}
export function nextDue(opts) {
  for (let h = 0; h <= opts.everyHours + 13; h++) {
    const t = opts.now + h * HOUR;
    if (jobDue({ ...opts, now: t, hourNow: hourAt(t) })) return h ? Math.floor(t / HOUR) * HOUR : t; // on the hour, unless it is due already
  }
  return null;
}

// What changed between a backup and the copy the app was started on? Empty = the same records.
export function compareTotals(backup, restored, live = null) {
  const bad = [];
  for (const [t, n] of Object.entries(backup.rows)) if (restored.rows[t] !== n) bad.push(`${t}: ${restored.rows[t] ?? "missing"} rows after the restore, ${n} in the backup`);
  for (const [t, a] of Object.entries(backup.dollars)) if (Math.abs((restored.dollars[t] ?? 0) - a) > 1) bad.push(`${t}: $${restored.dollars[t]} after the restore, $${a} in the backup`);
  if (!backup.rows.contributions) bad.push("the backup holds no contributions");
  // the live store has moved on since the backup, but not by a tenth
  if (live) for (const [t, n] of Object.entries(live.rows)) if (n > 1000 && (backup.rows[t] || 0) < n * 0.9) bad.push(`${t}: the backup has ${backup.rows[t] || 0} rows, the live database ${n}`);
  return bad;
}

// Which alerts go in the next email, and when. Repeats are gathered: after one email the next waits
// a quarter of an hour, so a crash loop is a handful of emails and not hundreds.
export const MAIL_GAP_MS = 15 * 60_000, MAIL_MAX_AGE_MS = 48 * HOUR;
export function composeMail(alerts) {
  if (!alerts.length) return null;
  const when = (t) => new Intl.DateTimeFormat("en-US", { timeZone: process.env.LOCAL_TZ || "America/New_York", dateStyle: "medium", timeStyle: "short" }).format(new Date(t));
  return {
    subject: alerts.length === 1 ? `FEC Terminal: ${alerts[0].subject}` : `FEC Terminal: ${alerts.length} problems (${alerts[alerts.length - 1].subject})`,
    text: `${alerts.map((a) => `${a.subject}\n${when(a.at)}\n${a.detail || ""}`).join("\n\n")}\n\nThese are also in the app, under the bell.`,
  };
}

export function registerUpkeep(app, { dataDir, persistent, db, settingGet, settingSet, alertAdd, backup, busy, rehearsal }) {
  const read = (k) => { try { return JSON.parse(settingGet(k) || "null"); } catch { return null; } };
  const save = (k, v) => { settingSet(k, JSON.stringify(v)); return v; };
  const dbFile = path.join(dataDir, "fec-terminal.db"), backupDir = path.join(dataDir, "backups"), restoreDir = path.join(backupDir, ".restore-test");
  const state = { job: null, startedAt: null };
  const day = () => new Date().toISOString().slice(0, 10);
  const system = (subject, detail, ref) => alertAdd([{ kind: "system", subject, detail: String(detail).slice(0, 900), ref }]);

  const verify = (mode, file) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-warnings", path.join(HERE, "verify.js"), mode, file], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 20 * 60_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-600); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      try { if (code === 0) return resolve(JSON.parse(out)); } catch { /* reported below */ }
      reject(new Error(signal ? `the check was ended by ${signal}` : (err.match(/^\w*Error: (.*)$/m)?.[1] || err.trim().split("\n").pop() || `exit code ${code}`)));
    });
  });

  // ---- nightly: the live file, every table and index ----
  // The live file and not the backup: a backup is written afresh, indexes included, so damage to a
  // live index would not show in it.
  async function checkIntegrity(trigger) {
    let r;
    try { r = await verify("integrity", dbFile); }
    catch (e) {
      console.warn("[upkeep] integrity check could not run:", e.message);
      system("The nightly database check could not run", e.message, `integrity-run:${day()}`);
      return save("integrityLast", { ...(read("integrityLast") || {}), triedAt: Date.now(), error: e.message });
    }
    if (r.ok) console.log(`[upkeep] integrity check passed (${r.seconds}s)`);
    else {
      console.error("[upkeep] INTEGRITY CHECK FAILED:", r.problems.join(" | "));
      system("The database failed its integrity check", `${r.problems.slice(0, 5).join(" · ")}. Nothing was changed. Backups are kept and none are deleted until a check passes again.`, `integrity-bad:${day()}`);
    }
    return save("integrityLast", { at: Date.now(), triedAt: Date.now(), ok: r.ok, seconds: r.seconds, trigger, ...(r.ok ? {} : { problems: r.problems }) });
  }

  // ---- weekly: start the app on the newest backup ----
  const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.on("error", reject); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  async function startOnCopy(dir) {
    const port = await freePort();
    const child = spawn(process.execPath, ["--no-warnings", path.join(HERE, "index.js")], { stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, DATA_DIR: dir, PORT: String(port), RESTORE_TEST: "1", SMTP_USER: "", SMTP_PASSWORD: "" } });
    let log = "", ended = null;
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log = (log + d).slice(-2000); });
    const gone = new Promise((resolve) => { child.on("error", (e) => { ended = e.message; resolve(); }); child.on("close", (code, signal) => { ended = ended || (signal ? `signal ${signal}` : `exit code ${code}`); resolve(); }); });
    const get = async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`${p} answered HTTP ${r.status}`); return r.json(); };
    try {
      let health = null;
      for (const until = Date.now() + 120_000; !health;) {
        if (ended) throw new Error(`the app did not start on the backup (${ended}): ${log.trim().split("\n").pop()}`);
        if (Date.now() > until) throw new Error("the app did not answer within two minutes of starting on the backup");
        try { health = await get("/api/health"); } catch { await new Promise((r) => setTimeout(r, 500)); }
      }
      if (!health.cachePersistent) throw new Error("the app started but could not open the restored database");
      const found = await get("/api/find?q=smith"); // through the app, not around it
      if (!found.donors?.length) throw new Error("the app started on the backup but found no donors in it");
    } finally {
      if (!ended) child.kill("SIGTERM");
      const t = setTimeout(() => child.kill("SIGKILL"), 15_000);
      await gone; clearTimeout(t);
    }
  }
  async function testRestore(trigger) {
    const t0 = Date.now(), newest = backup.list()[0];
    const done = (r) => save("restoreLast", { at: Date.now(), trigger, file: newest?.file || null, seconds: Math.round((Date.now() - t0) / 1000), ...r });
    if (!newest) return done({ ok: false, error: "There is no backup to test yet." });
    try {
      const disk = fs.statfsSync(backupDir);
      if (disk.bavail * disk.bsize < newest.bytes * 2) throw new Error("not enough free disk space for a test copy");
      fs.rmSync(restoreDir, { recursive: true, force: true });
      fs.mkdirSync(restoreDir, { recursive: true });
      const source = path.join(backupDir, newest.file), copy = path.join(restoreDir, "fec-terminal.db");
      // as a stream: fs.copyFile spins for ever when the source turns out shorter than its listed size
      await pipeline(fs.createReadStream(source, { highWaterMark: 1 << 20 }), fs.createWriteStream(copy), { signal: AbortSignal.timeout(15 * 60_000) });
      const copied = fs.statSync(copy).size;
      if (copied !== newest.bytes) throw new Error(`only ${(copied / 1e6).toFixed(0)} MB of its ${(newest.bytes / 1e6).toFixed(0)} MB could be read`);
      const before = await verify("totals", source);
      await startOnCopy(restoreDir);
      const bad = compareTotals(before, await verify("totals", copy), await verify("totals", dbFile));
      if (bad.length) throw new Error(bad.slice(0, 4).join(" · "));
      console.log(`[upkeep] test restore passed: ${newest.file}, ${before.rows.contributions.toLocaleString()} contributions, ${Math.round((Date.now() - t0) / 1000)}s`);
      return done({ ok: true, rows: before.rows.contributions, dollars: before.dollars.contributions });
    } catch (e) {
      console.error("[upkeep] TEST RESTORE FAILED:", e.message);
      system("The test restore of the backup failed", `${newest.file}: ${e.message}`, `restore-bad:${day()}`);
      return done({ ok: false, error: e.message });
    } finally { try { fs.rmSync(restoreDir, { recursive: true, force: true }); } catch { /* removed before the next test */ } }
  }

  // ---- schedule: one job at a time, never during a bulk import ----
  const JOBS = { integrity: checkIntegrity, restore: testRestore };
  async function run(job, trigger) {
    if (state.job) return { error: "A check is already running." };
    if (busy()) return { error: "A bulk import or a backup is running; try again when it has finished." };
    Object.assign(state, { job, startedAt: Date.now() });
    let timer; // every step has its own limit; this one makes sure a stuck job cannot block the rest for good
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("gave up after an hour")), HOUR); timer.unref(); });
    try { return await Promise.race([JOBS[job](trigger), late]); }
    catch (e) { system(job === "restore" ? "The test restore did not finish" : "The nightly database check did not finish", e.message, `${job}-stuck:${day()}`); throw e; }
    finally { clearTimeout(timer); Object.assign(state, { job: null, startedAt: null }); }
  }
  const integrityPlan = () => { const l = read("integrityLast"); return { lastAt: l?.at || 0, everyHours: 24, atHour: nightHour }; };
  const restorePlan = () => { const l = read("restoreLast"); return l && !l.ok ? { lastAt: l.at, everyHours: 24, atHour: nightHour } : { lastAt: l?.at || 0, everyHours: 168, atHour: nightHour }; }; // a failed test is repeated the next night
  const due = (plan) => jobDue({ ...plan, now: Date.now(), hourNow: hourAt() });
  async function sweep() {
    if (!persistent || state.job || busy()) return;
    settingSet("runSeenAt", String(Date.now()));
    // a check that could not run is tried again hourly, not every sweep
    if (due(integrityPlan()) && Date.now() - (read("integrityLast")?.triedAt || 0) > HOUR) await run("integrity", "schedule");
    if (backup.due()) backup.run("schedule");
    if (due(restorePlan()) && backup.list().length) await run("restore", "schedule");
  }

  // ---- email: `system` alerts not yet sent, oldest first ----
  const mailer = { busy: false, failures: 0, nextTry: 0 };
  async function flushMail() {
    const cfg = mailConfig();
    const d = db();
    if (!cfg.ready || !d || mailer.busy || Date.now() < mailer.nextTry) return;
    const pointer = settingGet("mailSentId");
    if (pointer == null) { settingSet("mailSentId", String(d.prepare("SELECT COALESCE(MAX(id), 0) id FROM alert_feed").get().id)); return; } // just set up: start from now
    const rows = d.prepare("SELECT id, at, subject, detail FROM alert_feed WHERE kind = 'system' AND id > ? AND at > ? ORDER BY id LIMIT 20").all(Number(pointer) || 0, Date.now() - MAIL_MAX_AGE_MS);
    if (!rows.length || Date.now() - (read("mailLast")?.sentAt || 0) < MAIL_GAP_MS) return;
    mailer.busy = true;
    try {
      await sendMail(cfg, composeMail(rows));
      settingSet("mailSentId", String(rows[rows.length - 1].id));
      save("mailLast", { ok: true, at: Date.now(), sentAt: Date.now(), alerts: rows.length });
      mailer.failures = 0;
      console.log(`[mail] sent ${rows.length} alert${rows.length === 1 ? "" : "s"}`);
    } catch (e) {
      mailer.nextTry = Date.now() + [1, 2, 5, 15, 30, 60][Math.min(5, mailer.failures++)] * 60_000;
      save("mailLast", { ...(read("mailLast") || {}), ok: false, at: Date.now(), error: e.message });
      console.warn("[mail]", e.message);
    } finally { mailer.busy = false; }
  }

  // ---- did the last run end properly? ----
  // A crash of the server leaves a line in exits.log (server/run.js). A power cut, a Mac restart or
  // a killed container leaves nothing at all — except that nobody wrote down a proper stop.
  function noticeCutOff() {
    const boot = Number(settingGet("runBootAt") || 0), clean = Number(settingGet("runCleanAt") || 0), seen = Number(settingGet("runSeenAt") || 0);
    let crash = 0;
    try { crash = JSON.parse(fs.readFileSync(path.join(dataDir, "exits.log"), "utf8").trim().split("\n").pop()).at || 0; } catch { /* never crashed */ }
    settingSet("runBootAt", String(Date.now()));
    if (!boot || clean >= boot || crash >= boot) return;
    const t = (x) => new Date(x).toLocaleString("en-US", { timeZone: process.env.LOCAL_TZ || "America/New_York", dateStyle: "medium", timeStyle: "short" });
    system("The app was cut off and has started again", `It was last known to be running at ${t(Math.max(seen, boot))} and started again at ${t(Date.now())}. It had no chance to shut down: the Mac restarted or lost power, or Docker ended the container.`, `cutoff:${boot}`);
  }
  const markCleanStop = () => settingSet("runCleanAt", String(Date.now()));

  const status = () => {
    const now = Date.now(), cfg = mailConfig();
    return { running: state.job, startedAt: state.startedAt, hour: nightHour,
      integrity: { last: read("integrityLast"), nextAt: nextDue({ ...integrityPlan(), now }) },
      restore: { last: read("restoreLast"), nextAt: nextDue({ ...restorePlan(), now }) },
      mail: { ready: cfg.ready, missing: cfg.missing, problem: cfg.problem, host: cfg.host, recipients: cfg.to.length, last: read("mailLast") } }; // no addresses: the page has no login
  };
  app.get("/api/admin/upkeep", (_req, res) => res.json(status()));
  app.post("/api/admin/upkeep/run", (req, res) => {
    const job = String(req.body?.job || "");
    if (!JOBS[job]) return res.status(400).json({ error: { message: "Choose integrity or restore." } });
    if (state.job || busy()) return res.status(409).json({ error: { message: state.job ? "A check is already running." : "A bulk import or a backup is running; try again when it has finished." } });
    run(job, "manual").catch((e) => console.warn("[upkeep]", e.message));
    res.json(status());
  });
  let lastTest = 0;
  app.post("/api/admin/mail/test", async (_req, res) => {
    if (Date.now() - lastTest < 20_000) return res.status(429).json({ error: { message: "A test was just sent; wait a few seconds." } });
    lastTest = Date.now();
    try {
      const r = await sendMail(mailConfig(), { subject: "FEC Terminal: test email", text: "Email from the FEC terminal works. You will hear from it when the app stops unexpectedly, or when a backup, the nightly database check or the weekly test restore fails." });
      save("mailLast", { ...(read("mailLast") || {}), ok: true, at: Date.now(), error: undefined });
      res.json({ ok: true, ...r });
    } catch (e) { res.status(502).json({ error: { message: e.message } }); }
  });

  if (!rehearsal && persistent) {
    try { noticeCutOff(); } catch (e) { console.warn("[upkeep]", e.message); }
    try { fs.rmSync(restoreDir, { recursive: true, force: true }); } catch { /* left for the next test */ }
    setInterval(() => sweep().catch((e) => console.warn("[upkeep]", e.message)), 600_000).unref();
    setTimeout(() => flushMail().catch((e) => console.warn("[mail]", e.message)), 10_000).unref();
    setInterval(() => flushMail().catch((e) => console.warn("[mail]", e.message)), 60_000).unref();
  }
  return { status, markCleanStop, integrityFailed: () => read("integrityLast")?.ok === false };
}
