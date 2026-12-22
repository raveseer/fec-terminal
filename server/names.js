// Instant name search. Every name the app has stored — federal candidates and committees, state
// accounts, county and city accounts, donors in all three — is in one full-text index with its
// totals worked out ahead, so a search reads a few rows instead of adding up the ledger.
//
// The index is a separate, disposable file in the temporary folder, built by a child process
// (server/names-build.js) at startup and again when the records have changed. It is never in a
// backup, and until the first build is done every search falls back to reading the tables.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const { DatabaseSync } = await import("node:sqlite").catch(() => ({})); // older Node: no store, no index

const HERE = path.dirname(fileURLToPath(import.meta.url));
const split = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const joined = (s) => String(s || "").replace(/['’`-]/g, ""); // O'BRIEN is found as "obrien" and as "o brien"
// the distinct words of one or more spellings of a name
export const wordsOf = (names) => [...new Set((names || []).flatMap((n) => [...split(n), ...(/['’`-]/.test(String(n || "")) ? split(joined(n)) : [])]))].join(" ");
// A search: each word may be the start of a word in the name, in any order. Single letters ("smith j")
// narrow the result but cannot be searched for alone.
export function parseQuery(q) {
  const all = [...new Set(split(joined(q)))].slice(0, 8);
  return { words: all.filter((w) => w.length > 1), letters: all.filter((w) => w.length === 1) };
}
const starts = (words, w) => words.startsWith(w) || words.includes(` ${w}`);
export const matches = (words, p) => p.words.every((w) => starts(words, w)) && p.letters.every((w) => starts(words, w));

const MIN_GAP_MS = 30 * 60_000, MAX_AGE_MS = 24 * 3_600_000, FRESH_MAX = 50_000;
export function createNames({ db, dataDir, busy = () => false }) {
  const dir = path.join(os.tmpdir(), `fec-names-${crypto.createHash("sha1").update(path.resolve(dataDir)).digest("hex").slice(0, 10)}`);
  const state = { builtAt: null, building: false, seconds: null, counts: null, error: null, soon: false, triedAt: 0 };
  let ix = null, sig = "";
  const fresh = new Map(); // donors first seen since the index was built: key → { name, words, at }

  // changes when records are added; cheap enough to ask every minute
  const signature = () => ["donor_names", "fec_candidate", "fec_committee", "tn_entity", "local_filer", "local_item", "tn_contract", "tn_incentive", "tn_payment", "tn_report_detail", "candidate_totals", "local_doc", "tn_interest", "tn_penalty", "fec_case", "us_member", "us_ld203"]
    .map((t) => { try { return db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n; } catch { return 0; } }).join("|");

  function open(file, info) {
    const d = new DatabaseSync(file, { readOnly: true });
    const ranges = Object.fromEntries(d.prepare("SELECT kind, lo, hi FROM meta").all().map((r) => [r.kind, r]));
    const next = { d, file, ranges, find: d.prepare("SELECT n.key, n.name, n.total, n.n, n.info, n.words FROM fts JOIN names n ON n.id = fts.rowid WHERE fts MATCH ? AND fts.rowid BETWEEN ? AND ? ORDER BY fts.rowid"), rival: d.prepare("SELECT rivals FROM pairs WHERE local = ?") };
    const old = ix;
    ix = next;
    Object.assign(state, { builtAt: Date.now(), seconds: info.seconds, counts: info.counts, pairs: info.pairs, error: null });
    if (old) { try { old.d.close(); fs.unlinkSync(old.file); } catch { /* cleared at the next start */ } }
  }

  function build() {
    if (state.building) return Promise.resolve(false);
    Object.assign(state, { building: true, soon: false, triedAt: Date.now() });
    const started = Date.now(), was = signature(), file = path.join(dir, `names-${started}.db`);
    return new Promise((resolve) => {
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* the child reports it */ }
      const child = spawn(process.execPath, ["--no-warnings", path.join(HERE, "names-build.js"), path.join(dataDir, "fec-terminal.db"), file], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 10 * 60_000);
      const done = (problem) => {
        clearTimeout(timer);
        state.building = false;
        if (problem) { state.error = problem; console.warn("[names] index not built:", problem); try { fs.unlinkSync(file); } catch { /* never written */ } }
        resolve(!problem);
      };
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err = (err + d).slice(-600); });
      child.on("error", (e) => done(e.message));
      child.on("close", (code, signal) => {
        if (code !== 0) return done(signal ? `ended by ${signal}` : err.match(/^\w*Error: (.*)$/m)?.[1] || `exit code ${code}`);
        try {
          const info = JSON.parse(out);
          open(file, info);
          sig = was;
          for (const [k, v] of fresh) if (v.at < started) fresh.delete(k); // those are in the new index
          console.log(`[names] ${info.names.toLocaleString()} names indexed, ${info.pairs.toLocaleString()} local donors with a possible match, ${(info.gifts || 0).toLocaleString()} state gifts, in ${info.seconds}s`);
          done(null);
        } catch (e) { done(e.message); }
      });
    });
  }
  function sweep() {
    if (state.building || busy()) return;
    const now = Date.now(), age = now - (state.builtAt || 0);
    if (!ix) { if (now - state.triedAt > 10 * 60_000) build(); return; } // a failed build is tried again after ten minutes
    if (state.soon ? now - state.triedAt > 60_000 : age > MAX_AGE_MS || (age > MIN_GAP_MS && signature() !== sig)) build();
  }

  // up to `limit` names of one kind, the most important first; null = no index yet
  function find(kind, q, limit, offsetMax = 20_000) {
    const p = typeof q === "string" ? parseQuery(q) : q, r = ix?.ranges[kind];
    if (!ix || !r) return null;
    if (!p.words.length) return [];
    const out = [];
    let seen = 0;
    for (const row of ix.find.iterate(p.words.map((w) => `"${w}"*`).join(" "), r.lo, r.hi)) {
      if (++seen > offsetMax) break;
      if (p.letters.length && !matches(row.words, p)) continue;
      out.push({ key: row.key, name: row.name, total: row.total, n: row.n, ...JSON.parse(row.info) });
      if (out.length >= limit) break;
    }
    return out;
  }
  // the biggest names of one kind that fit, for a page that has not been searched yet
  function top(kind, limit, fits = () => true) {
    const r = ix?.ranges[kind], out = [];
    if (r) for (const row of ix.d.prepare("SELECT key, name, total, n, info FROM names WHERE id BETWEEN ? AND ? ORDER BY id").iterate(r.lo, r.hi)) { const x = { key: row.key, name: row.name, total: row.total, n: row.n, ...JSON.parse(row.info) }; if (fits(x)) out.push(x); if (out.length >= limit) break; }
    return out;
  }
  const freshKeys = (p, limit = 50) => { const out = []; for (const [k, v] of fresh) if (matches(v.words, p)) { out.push(k); if (out.length >= limit) break; } return out; };

  return {
    state, build, sweep, find, top, dir,
    ready: () => !!ix,
    handle: () => ix?.d || null, // the index itself, read-only, for tables other modules put in it
    // a donor name seen for the first time, so it can be found before the next build
    note(key, name) { if (!ix && !state.building) return; if (fresh.size >= FRESH_MAX) { state.soon = true; return; } const v = fresh.get(key); fresh.set(key, { name, words: wordsOf([name, String(key).split("|")[0], v?.words]), at: Date.now() }); },
    // donor keys for a search, biggest givers first, new ones included; null = no index yet
    donorKeys(q, limit) {
      const p = parseQuery(q), hit = find("donor", p, limit);
      return hit && [...new Set([...hit.map((h) => h.key), ...(p.words.length ? freshKeys(p) : [])])];
    },
    freshDonorKeys: (q) => { const p = parseQuery(q); return p.words.length ? freshKeys(p) : []; },
    // county and city donors with a possible match elsewhere, for the merge queue (server/merge.js)
    pairs: () => (ix ? ix.d.prepare("SELECT * FROM pairs").all().map((p) => ({ ...p, matches: JSON.parse(p.matches) })) : []),
    cityCounty() { if (ix && !ix.cities) { try { ix.cities = JSON.parse(ix.d.prepare("SELECT v FROM facts WHERE k = 'cityCounty'").get()?.v || "{}"); } catch { ix.cities = {}; } } return ix?.cities || {}; },
    rivals: (local) => ix?.rival.get(local)?.rivals ?? null, // how many state and federal donors share that name
    // Near misses for "did you mean": donors sharing the first letters of any word. Wide on purpose; the
    // caller ranks them by likeness.
    nearDonors(q, limit = 300) {
      const p = parseQuery(q), seen = new Map();
      if (!ix) return null;
      for (const len of [4, 3]) {
        for (const w of p.words.filter((x) => x.length >= len).sort((a, b) => b.length - a.length).slice(0, 3)) for (const d of find("donor", { words: [w.slice(0, len)], letters: [] }, limit)) seen.set(d.key, d);
        if (seen.size >= 20) break;
      }
      return [...seen.values()];
    },
    start() {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* written over */ }
      setTimeout(() => build(), 3000).unref();
      setInterval(sweep, 60_000).unref();
    },
    close() { try { ix?.d.close(); } catch { /* closed */ } ix = null; },
  };
}
