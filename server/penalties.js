// Penalties and late filers.
//
//   State    civil penalties the Registry of Election Finance voted on, read from its meeting minutes; the
//            Registry's own lists of candidates and PACs that have not filed; its filing deadlines
//   Federal  the FEC's administrative fines (its own file), and its enforcement cases and settlements
//            (matters under review and dispute resolution), through the FEC's API
//   Calendar what is due when, and who is behind
//
// The minutes are prose, so each entry here is read by pattern and keeps the sentence it rests on and a link to
// the minutes. An entry the reader is not sure of says so. Nothing is scored.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { orgKey, tidy } from "./paid.js";

const run = promisify(execFile);
const TN = "https://www.tn.gov";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
export const FINES_URL = "https://cg-519a459a-0ea3-42c2-b7bc-fa1143481f74.s3-us-gov-west-1.amazonaws.com/bulk-downloads/data.fec.gov/admin_fine.csv";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (v) => Math.round((Number(v) || 0) * 100) / 100;
const strip = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&ndash;|&mdash;/g, "-").replace(/\s+/g, " ").trim();
// "March 31, 2026" or "4/10/2026" as 2026-03-31
export const isoDate = (s) => {
  const t = String(s || ""), a = t.match(/\b([A-Z][a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})\b/), b = t.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (a && MONTHS.indexOf(a[1].toLowerCase()) >= 0) return `${a[3]}-${String(MONTHS.indexOf(a[1].toLowerCase()) + 1).padStart(2, "0")}-${a[2].padStart(2, "0")}`;
  return b ? `${b[3]}-${b[1].padStart(2, "0")}-${b[2].padStart(2, "0")}` : "";
};
const money = (s) => { const m = String(s || "").match(/\$\s?([\d,]+(?:\.\d\d)?)/); return m ? Number(m[1].replace(/,/g, "")) : null; };

// =====================================================================================
//  The Registry's minutes
// =====================================================================================
const FOOTER = /^\s*(?:[\d.]+\s+Minutes\s+\d+\s+of\s+\d+|\d{1,3}|Page\s+\d+(?:\s+of\s+\d+)?)\s*$/i;
const CASE = "C?\\d{2}-\\d{1,3}", RUN = new RegExp(`(?:Case\\s+Nos?\\.?\\s*)?${CASE}(?:\\s*(?:,\\s*and|,|and|&)\\s*${CASE})*`, "g");
const HEAD = new RegExp(`^(?!Member|Members|The |Staff|Director|This |Following|After |However|Case |On motion|A motion)([A-Z“"].{1,170}?),\\s+(?:Case\\s+Nos?\\.?\\s*${CASE}|C\\d{2}-\\d{1,3})`), OLD = new RegExp(`^(${CASE.slice(2)})\\s+([A-Z].+)$`);
const ABBR = /\b(Mr|Mrs|Ms|Dr|Rep|Sen|Jr|Sr|No|Nos|Inc|Co|St|Hon|Esq|vs|v|Ave|Blvd|Gov|Lt|Col)\./g, DOT = "\u2024";
const sentences = (text) => String(text || "").replace(ABBR, `$1${DOT}`).replace(/([A-Z])\.(?=\s?[A-Z]\b|\s[A-Z][a-z])/g, `$1${DOT}`).replace(/(\d)\.(\d)/g, `$1${DOT}$2`).split(/(?<=[.!?])["”)]?\s+(?=[A-Z“"(])/).map((s) => s.replaceAll(DOT, ".").trim()).filter(Boolean);
const isProse = (l) => (/[.;]\s*$/.test(l) && !/\b(Jr|Sr|Inc|Co|II|III|IV)\.\s*$/.test(l)) || /^[a-z0-9(]/.test(l) || /^(Member|Members|The |Staff|Director|This |Following|After |However|Chairman|Mr\.|Ms\.|On motion|A motion)/.test(l) || /\b(moved|seconded|motion|voted|recused)\b/.test(l);
const SMALL = new Set(["of", "for", "to", "the", "and", "a", "an", "in", "on", "or", "by", "with", "be"]);
const capital = (w) => SMALL.has(w.toLowerCase()) || /^[A-Z(“"/&]/.test(w) || /^\d/.test(w);
// a row of names: every part between commas is short and written with capitals ("Zed Hale, East Nowhere Club, A.Z. Lark, Jr.")
const looksLikeNames = (l) => !/[.;:]\s*$/.test(l.replace(/\b(Jr|Sr|Inc|Co|II|III|IV)\.\s*$/, "")) && l.split(/\s*,\s*/).every((part) => { const w = part.split(" ").filter(Boolean); return w.length > 0 && w.length <= 9 && w.filter(capital).length >= Math.ceil(w.length * 0.8) && !/\b(was|were|is|are|that|this|these|requested|presented|appeared|reviewed)\b/.test(part); });
// a heading: "Requests for Reconsideration:" or a short line in Title Case with no comma, coming after a finished sentence
const TOPIC = /\b(Complaints?|Reconsiderations?|Show Cause|Civil Penalt(?:y|ies)|Hearings?|Audits?|Settlements?|Statements?|Appeals?|Orders?|Notices?|Matters|Business|Reports?|Minutes|Opinions?|Requests?|Persons?|Consideration|Discussion|Adjourn\w*|Announcements?|Legislati\w+|Budget|Rules|Election of|Update)\b/i;
const isHeading = (l) => /:\s*$/.test(l) || /^(Reconsiderations?|Audits?|Complaints?|Appeals?|Settlements?|Adjournment|Announcements?)$/i.test(l) || (TOPIC.test(l) && l.length <= 90 && /^[A-Z]/.test(l) && !/[.,;]/.test(l) && l.split(" ").length <= 10 && l.split(" ").length > 1 && l.split(" ").every((w) => SMALL.has(w.toLowerCase()) || /^[A-Z(“"/&]/.test(w) || /^\d/.test(w)));
const VERBS = [["upheld", /\bnot to reconsider\b|\b(?:uphold|affirm|let stand)\b|\bdeny\b[^.]*\breconsider/i], ["assessed", /\b(?:re)?assess(?:ed|ing)?\b/i], ["reduced", /\breduc(?:e|ed|ing)\b/i], ["rescinded", /\b(?:rescind(?:ed)?|vacat(?:e|ed)|set aside|waiv(?:e|ed))\b/i], ["no action", /\btake no (?:further )?action\b|\bdismiss(?:ed)?\b/i],
  ["show cause", /\bshow cause\b/i], ["referred", /\brefer(?:red)?\b/i], ["reconsider", /\breconsider\b/i], ["continued", /\b(?:defer(?:red)?|reset|continu(?:e|ed)|tabl(?:e|ed)|postpon(?:e|ed))\b/i], ["procedural", /\b(?:consolidate|accept|adopt|allow|approve|amend)\b/i]];
const SOFT = new Set(["procedural", "reconsider"]);
const PASS = /\b(passed|carried|approved|adopted|unanimously)\b/i, FAILED = /\b(failed|not seconded|withdrew|withdrawn|died for|lack of a second)\b/i;
// what a block of minutes says was moved, and whether it carried
export function motionsOf(block) {
  const list = sentences(block), out = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i], earlier = /\bat its\s+(?:[A-Z][a-z]+\s+\d{1,2},?\s+\d{4}|previous|prior|last)\b[^.]*\bmeeting\b/i.test(s);
    const voted = s.match(/\bvoted\b[^.]*?\b((?:not\s+)?to\s+.+)/i), made = s.match(/\bmotion was made by\b.*?\bto\s+(.+)/i), moved = s.match(/\bmoved\s+(?:to\s+)?(.+)/i), amended = s.match(/\bamend(?:ed|ment|s)?\b.*?\bmotion\b.*?\bto\s+(.+)/i), final = s.match(/\bmotion that (?:passed|carried) was to\s+(.+)/i);
    const bare = !voted && !made && !moved && /^(?:This matter was |The Registry (?:then )?|These matters were )?(?:continued|reset|deferred)\b|^Deferred\b/i.test(s) ? s : null;
    const phrase = final?.[1] || voted?.[1] || made?.[1] || amended?.[1] || moved?.[1] || bare;
    if (!phrase) continue;
    // "moved to consolidate and take no action": what was decided counts before how it was handled
    const found = VERBS.map(([type, re]) => ({ type, i: phrase.search(re) })).filter((v) => v.i >= 0).sort((a, b) => a.i - b.i), at = found.find((v) => !SOFT.has(v.type)) || found[0];
    if (!at) continue;
    const m = { type: at.type, amount: null, was: null, basis: "", passed: null, earlier, sentence: s };
    if (at.type === "assessed") { m.amount = money(phrase.slice(at.i)); m.basis = /\beach\b/i.test(phrase) ? "each" : /\btotal\b/i.test(phrase) ? "total" : ""; }
    else if (at.type === "reduced") { m.amount = money((phrase.match(/\bto\s+\$\s?[\d,]+(?:\.\d\d)?/i) || [])[0]); m.was = money((phrase.match(/\bfrom\s+\$\s?[\d,]+(?:\.\d\d)?/i) || [])[0]); m.basis = /\beach\b/i.test(phrase) ? "each" : /\btotal\b/i.test(phrase) && !/\beach\b/i.test(phrase) ? "total" : ""; }
    else if (at.type === "rescinded") m.amount = 0;
    else if (at.type === "upheld") m.amount = money(phrase);
    // carried or not: said in the sentence itself, or in the ones after it up to the next motion
    if (voted || bare || final) m.passed = true;
    if (FAILED.test(s)) m.passed = false;
    else if (!voted && !bare && PASS.test(s.slice(s.search(/\bmoved\b|\bmotion\b/i))) && !/friendly amendment/i.test(s)) m.passed = true;
    for (let j = i + 1; m.passed == null && j < list.length && j <= i + 5; j++) {
      if (/\bmoved\b|\bmotion was made\b|\bboard voted\b|\bamend\w* (?:his|her|the) motion to\b/i.test(list[j]) && !/^(?:The|Which) motion\b/i.test(list[j]) && !/\bseconded the motion\b/i.test(list[j])) break;
      if (FAILED.test(list[j])) m.passed = false; else if (PASS.test(list[j])) m.passed = true;
    }
    out.push(m);
  }
  return out;
}
const PENALTY = new Set(["assessed", "reduced", "rescinded", "upheld"]);
// what became of a matter at this meeting: the last motion about the penalty that carried, else the last other one that did
function outcomeOf(block) {
  const all = motionsOf(block).filter((m) => !m.earlier && m.type !== "procedural" && m.type !== "reconsider"), carried = all.filter((m) => m.passed === true);
  const pick = carried.filter((m) => PENALTY.has(m.type)).at(-1) || carried.at(-1) || null;
  if (pick) return { kind: pick.type, amount: pick.amount, was: pick.was, basis: pick.basis, quote: pick.sentence.slice(0, 400), sure: pick.amount != null || !PENALTY.has(pick.type) };
  const open = all.filter((m) => PENALTY.has(m.type) && m.passed == null).at(-1);
  if (open) return { kind: open.type, amount: open.amount, was: open.was, basis: open.basis, quote: open.sentence.slice(0, 400), sure: false };
  return /\$\s?\d/.test(block) ? { kind: "unclear", amount: null, was: null, basis: "", quote: sentences(block).find((s) => /\$\s?\d/.test(s))?.slice(0, 400) || "", sure: false } : null;
}
// names typed in a row: "Zed Hale, Kim Lee, A.Z. Lark, Jr., East Nowhere Republican Club"
const splitNames = (text) => { const out = []; for (const part of String(text || "").split(/\s*[,;]\s*/).map((x) => x.trim()).filter(Boolean)) { if (/^(Jr|Sr|II|III|IV|Inc|LLC|PAC)\.?$/i.test(part) && out.length) out[out.length - 1] += `, ${part}`; else out.push(part); } return out.filter((n) => n.length > 2 && n.length < 90); };

// the minutes of one meeting: { date, matters: [{ cases, name, by, section, kind, amount, was, basis, total, violation, quote, sure }] }
export function parseMinutes(text) {
  const lines = String(text || "").replace(/\f/g, "\n").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l && !FOOTER.test(l)).map((l) => l.replace(/^\d{1,2}\.\s+(?=[A-Z])/, ""));
  const date = isoDate(lines.slice(0, 14).join(" ")), matters = [];
  let section = "", cur = null, names = null; // cur: { heads: [{ name, by, cases }], violation, lines }
  const close = () => {
    if (!cur) return;
    const block = cur.lines.join(" "), o = outcomeOf(block) || (cur.old ? null : { kind: /\bsee (above|below)\b/i.test(block) ? "see the related case" : "discussed", amount: null, was: null, basis: "", quote: sentences(block)[0]?.slice(0, 300) || "", sure: true });
    if (o) cur.heads.forEach((h, n) => {
      const each = o.basis === "each" || (!o.basis && cur.heads.length === 1 && h.cases.length === 1), total = o.amount == null ? null : o.basis === "each" ? o.amount * Math.max(1, h.cases.length) : o.basis === "total" ? (n === 0 ? o.amount : 0) : o.amount * (cur.heads.length > 1 || h.cases.length > 1 ? Math.max(1, h.cases.length) : 1);
      matters.push({ cases: h.cases, name: h.name, by: h.by || "", section, kind: o.kind, amount: o.amount, was: o.was, basis: o.amount == null ? "" : o.basis || (each ? "" : cur.heads.length > 1 || h.cases.length > 1 ? "each" : ""), total: total == null ? null : round(total), violation: cur.violation || "", quote: o.quote, sure: !!o.sure && !(o.basis === "" && o.amount > 0 && (cur.heads.length > 1 || h.cases.length > 1)) });
    });
    cur = null;
  };
  const closeNames = (block) => {
    if (!names?.text.length) { names = null; return; }
    const o = outcomeOf(block);
    for (const name of splitNames(names.text.join(" "))) matters.push({ cases: [], name, by: "", section, kind: o?.kind || "listed", amount: null, was: null, basis: "", total: null, violation: "", quote: o?.quote || "", sure: !!o });
    names = null;
  };
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i];
    const old = l.match(OLD);
    if (old && /,\s+for\s+/.test(`${l} ${lines[i + 1] || ""}`)) { // "18-65 Joe Marsh, for failure to file a 2018 Pre-Primary … report."
      close();
      const head = `${old[2]} ${lines[i + 1] || ""} ${lines[i + 2] || ""}`, m = head.match(/^(.+?),\s+for\s+(.+?)\.(?:\s|$)/);
      cur = { old: true, heads: [{ name: (m ? m[1] : old[2]).trim(), cases: [old[1]] }], violation: m ? m[2].replace(/\s+/g, " ").slice(0, 200) : "", lines: [l] };
      continue;
    }
    if (/^Case\s+Nos?\.?\s*C?\d{2}-\d{1,3}\s+[A-Z]/.test(l) && !/\b(moved|voted|seconded|was|were)\b/.test(l)) {
      close(); if (names) closeNames(names.block.join(" "));
      const heads = [...l.matchAll(new RegExp(`Case\\s+Nos?\\.?\\s*(${CASE})\\s+(.+?)(?=[,;]\\s*Case\\s+No|$)`, "g"))].map((m) => { const by = m[2].match(/^(.*?)\s+by\s+(.+)$/); return { name: (by ? by[1] : m[2]).replace(/[\s,;]+$/, "").trim(), by: by ? by[2].trim() : "", cases: [m[1]] }; });
      if (heads.length) { cur = { heads, violation: "", lines: [] }; continue; }
    }
    if (HEAD.test(l) && !/\b(moved|voted|seconded)\b/.test(l.split(/Case\s+Nos?\./)[0])) {
      close(); if (names) closeNames(names.block.join(" "));
      while ((/(?:Case(?:\s+Nos?\.?)?|[,;]|\band|&)\s*$/.test(l) || l.split("(").length > l.split(")").length) && lines[i + 1] && l.length < 600) l = `${l} ${lines[++i]}`; // a row of cases runs on to the next line
      const colon = l.search(new RegExp(`(?<=${CASE})\\s*:`)), head = colon > 0 ? l.slice(0, colon) : l, rest = colon > 0 ? l.slice(colon).replace(/^\s*:\s*/, "") : "";
      const heads = []; let last = 0;
      for (const r of head.matchAll(RUN)) {
        const raw = head.slice(last, r.index).replace(/\([^)]*\)?/g, " ").split(/\s+[,;]\s*|\s{2,}/).map((x) => x.replace(/^[\s,;]+|[\s,;]+$/g, "").replace(/^and\s+/i, "")).filter(Boolean).at(-1) || "", by = raw.match(/^(.*?)\s+by\s+(.+)$/);
        if (raw) heads.push({ name: (by ? by[1] : raw).trim(), by: by ? by[2].trim() : "", cases: r[0].match(new RegExp(CASE, "g")) });
        else if (heads.length) heads[heads.length - 1].cases.push(...r[0].match(new RegExp(CASE, "g")));
        last = r.index + r[0].length;
      }
      if (heads.length) { cur = { heads, violation: "", lines: rest ? [rest] : [] }; continue; }
    }
    const tabled = !cur && l.match(/^(.{3,80}?)\s+(Issue Show Cause(?: Notice)?|Take No Action|No Action|Continued?|Deferred?|Dismiss(?:ed)?)$/);
    if (tabled && looksLikeNames(tabled[1].replace(/\s*\([^)]*\)/g, "")) && !/^(Name|Issue)\b/i.test(tabled[1])) {
      if (names) closeNames(names.block.join(" "));
      matters.push({ cases: [], name: tabled[1].replace(/\s*\((?:two|three|\d) cases?\)|\s*\(\dQ\)/gi, "").trim(), by: "", section, kind: /show cause/i.test(tabled[2]) ? "show cause" : /no action|dismiss/i.test(tabled[2]) ? "no action" : "continued", amount: null, was: null, basis: "", total: null, violation: "", quote: l, sure: true });
      continue;
    }
    const ended = i === 0 || /[.:)”"]\s*$/.test(lines[i - 1]) || HEAD.test(lines[i - 1]) || isHeading(lines[i - 1]);
    if (!cur?.old && ended && isHeading(l) && !isProse(l.replace(/:\s*$/, ""))) { close(); if (names) closeNames(names.block.join(" ")); section = l.replace(/:\s*$/, ""); continue; }
    if (cur) { cur.lines.push(l); continue; }
    // under a show-cause heading, rows of names come with no case number: each row, then what was moved about it
    const colon = /show cause|civil penalt|reconsider|complaint/i.test(section) && l.match(/^([A-Z][^:]{2,80}):\s+([A-Z].*)$/);
    if (colon && looksLikeNames(colon[1]) && !/^(Present|Absent|Note|Motion|Vote|Roll Call|Members?)$/i.test(colon[1])) { if (names) closeNames(names.block.join(" ")); cur = { heads: [{ name: colon[1].trim(), by: "", cases: [] }], violation: "", lines: [colon[2]] }; continue; }
    if (/^(Name|Respondent|Filer)\s+(Issue|Action|Recommendation|Report)\b/i.test(l)) continue;
    if (/show cause|possible issuance/i.test(section) && !isProse(l) && looksLikeNames(l)) { if (names?.block.length) closeNames(names.block.join(" ")); names = names || { text: [], block: [] }; names.text.push(l); continue; }
    if (names) { if (!names.block.length && /\b(Jr|Sr|Inc|Co|II|III|IV)\.\s*$/.test(l) && !/\b(moved|motion|voted|Registry)\b/.test(l)) names.text.push(l); else names.block.push(l); }
  }
  close(); if (names) closeNames(names.block.join(" "));
  return { date, matters };
}

// =====================================================================================
//  The Registry's lists of those who have not filed, and its deadlines
// =====================================================================================
const REPORT = /^(?:(?:1st|2nd|3rd|4th)\s+Quarter|Pre-?\s?Primary|Pre-?\s?General|(?:Early\s+|Annual\s+)?(?:Mid-?\s?Year|Year-?\s?End)(?:\s+Supplemental)?)(?:\s+\d{4})?$/i;
// { year, kind, rows: [{ report, name }] }
export function parseDelinquent(text) {
  const lines = String(text || "").replace(/\f/g, "\n").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l && !FOOTER.test(l));
  const title = lines.find((l) => /delinquent/i.test(l)) || "", year = (title.match(/\b(20\d\d)\b/) || lines.join(" ").match(/\b(20\d\d)\b/) || [])[1] || "", kind = /\bPAC\b|committee/i.test(title) ? "pac" : "candidate", rows = [];
  let report = "";
  for (const l of lines) {
    if (REPORT.test(l)) { report = l.replace(/\s+\d{4}$/, ""); continue; }
    if (!report || /delinquent|below is a list|that they have failed|failed to file/i.test(l) || l.length > 90 || /:$/.test(l) || (/\.$/.test(l) && !/\b(Jr|Sr|Inc|Co|II|III|IV)\.$/.test(l))) continue; // a sentence of explanation, not a name
    rows.push({ report, name: l });
  }
  return { year, kind, rows };
}
// the deadlines page: [{ year, schedule, report, due, from, to }]
export function parseDeadlines(html) {
  const text = String(html || "").replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<(?:br|\/p|\/tr|\/li|\/h\d|\/div|\/button|\/strong)[^>]*>/gi, "\n"), lines = text.split("\n").map(strip).filter(Boolean), out = [];
  let year = "", schedule = "", cur = null;
  for (const l of lines) {
    const due = l.match(/^(.{3,60}?)\s*[-–]\s*Due\s+(\d{1,2}\/\d{1,2}\/\d{4})/i), covers = l.match(/cover(?:s)? the period\s+(.+?)\s+through\s+(.+?)\.?$/i), head = !due && !covers && l.length < 110 && l.match(/^(20\d\d)\s*[-–]?\s*(.*)$/);
    if (head) { year = head[1]; schedule = head[2].replace(/filing deadlines?/i, "").replace(/^[\s-–]+|[\s-–]+$/g, "").trim(); cur = null; continue; }
    if (due && year) { cur = { year, schedule, report: due[1].trim(), due: isoDate(due[2]), from: "", to: "" }; out.push(cur); continue; }
    if (covers && cur) { cur.from = isoDate(covers[1]); cur.to = isoDate(covers[2]); cur = null; continue; }
    const span = cur && l.match(/^([A-Z][a-z]+ \d{1,2}, \d{4}) through ([A-Z][a-z]+ \d{1,2}, \d{4})/);
    if (span) { cur.from = isoDate(span[1]); cur.to = isoDate(span[2]); cur = null; }
  }
  return out;
}

// =====================================================================================
//  The FEC
// =====================================================================================
const csvRows = (text) => { const rows = []; let row = [], cell = "", q = false; const s = String(text || "").replace(/^\uFEFF/, ""); for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; } else if (c === '"') q = true; else if (c === ",") { row.push(cell); cell = ""; } else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.length > 1 || row[0]) rows.push(row); row = []; } else cell += c; } if (cell || row.length) { row.push(cell); rows.push(row); } return rows; };
// the FEC's file of administrative fines (late and missing reports)
export function parseFines(csv) {
  const rows = csvRows(csv), head = (rows.shift() || []).map((h) => h.trim().toLowerCase()), at = (n) => head.indexOf(n);
  if (at("case_number") < 0 || at("fine_amount") < 0) throw new Error("The FEC's file of fines is not laid out as expected.");
  return rows.map((r) => ({ no: String(r[at("case_number")] || "").trim(), cmteId: (r[at("cmte_id")] || "").trim(), name: (r[at("cmte_name")] || "").trim(), report: (r[at("report_type")] || "").trim(), year: (r[at("report_year")] || "").trim(), amount: Number(r[at("fine_amount")]) || 0,
    office: (r[at("office")] || "").trim(), state: (r[at("state")] || "").trim(), district: (r[at("district")] || "").trim(), candidate: (r[at("cand_name")] || "").trim(), late: (r[at("late_filed_not_filed")] || "").trim(), paid: (r[at("paid_yes_no")] || "").trim() })).filter((r) => r.no);
}
// one enforcement matter from the FEC's legal search: its largest penalty is taken once, since a settlement is repeated under each respondent
export function caseOf(r) {
  const d = r.dispositions || [], penalties = d.map((x) => Number(x.penalty) || 0), docs = (r.documents || []).filter((x) => x.url);
  return { type: r.type === "adrs" ? "adr" : r.type === "admin_fines" ? "af" : "mur", no: String(r.no || ""), name: r.name || "", opened: String(r.open_date || "").slice(0, 10), closed: String(r.close_date || "").slice(0, 10), respondents: (r.respondents || []).map(String),
    penalty: penalties.length ? Math.max(...penalties) : 0, outcomes: [...new Set(d.map((x) => x.disposition).filter(Boolean))].slice(0, 6), subjects: [...new Set((r.subjects || []).map((x) => x.subject).filter(Boolean))].slice(0, 6), cycles: (r.election_cycles || []).map(String),
    url: r.url ? `https://www.fec.gov${r.url}` : "", doc: docs.length ? `https://www.fec.gov${docs[docs.length - 1].url}` : "" };
}

// =====================================================================================
//  Gathering and pages
// =====================================================================================
export function registerPenalties(app, { db, settingGet, settingSet, fecFetch = null, fetcher = fetch, toText = null, gapMs = Number(process.env.PENALTY_GAP_MS || 1200), background = true, now = Date.now, firstYear = 2004 }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tn_minutes (url TEXT PRIMARY KEY, meeting TEXT, page TEXT, fetched_at INTEGER NOT NULL, matters INTEGER, error TEXT);
    CREATE TABLE IF NOT EXISTS tn_penalty (id INTEGER PRIMARY KEY, url TEXT NOT NULL, meeting TEXT, cases TEXT, name TEXT NOT NULL, okey TEXT, filed_by TEXT, section TEXT, kind TEXT, amount REAL, was REAL, basis TEXT, total REAL, violation TEXT, quote TEXT, sure INTEGER);
    CREATE INDEX IF NOT EXISTS idx_penalty_url ON tn_penalty(url);
    CREATE INDEX IF NOT EXISTS idx_penalty_meeting ON tn_penalty(meeting);
    CREATE TABLE IF NOT EXISTS tn_delinquent (kind TEXT NOT NULL, year TEXT NOT NULL, report TEXT NOT NULL, name TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, PRIMARY KEY (kind, year, report, name));
    CREATE TABLE IF NOT EXISTS tn_deadline (who TEXT NOT NULL, year TEXT NOT NULL, schedule TEXT NOT NULL, report TEXT NOT NULL, due TEXT, covers_from TEXT, covers_to TEXT, PRIMARY KEY (who, year, schedule, report));
    CREATE TABLE IF NOT EXISTS fec_fine (no TEXT PRIMARY KEY, cmte_id TEXT, name TEXT, report TEXT, year TEXT, amount REAL, office TEXT, state TEXT, district TEXT, candidate TEXT, late TEXT, paid TEXT);
    CREATE INDEX IF NOT EXISTS idx_fec_fine_cmte ON fec_fine(cmte_id);
    CREATE TABLE IF NOT EXISTS fec_case (type TEXT NOT NULL, no TEXT NOT NULL, name TEXT, opened TEXT, closed TEXT, respondents TEXT, penalty REAL, outcomes TEXT, subjects TEXT, cycles TEXT, url TEXT, doc TEXT, tn INTEGER DEFAULT 0, tn_why TEXT, fetched_at INTEGER NOT NULL, PRIMARY KEY (type, no));
    CREATE TABLE IF NOT EXISTS fec_due (year TEXT NOT NULL, report TEXT NOT NULL, name TEXT, due TEXT NOT NULL, PRIMARY KEY (year, report, due));`);
  const fail = (res, code, message) => res.status(code).json({ error: { message } }), qstr = (v) => (typeof v === "string" ? v.trim() : "");
  const tx = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* closed */ } throw e; } };
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const get = (k, d) => { try { const v = JSON.parse(settingGet(k) || "null"); return v ?? d; } catch { return d; } }, put = (k, v) => settingSet(k, JSON.stringify(v));
  const state = { running: false, what: "", errors: [], startedAt: null, finishedAt: null, did: {} };
  const gap = () => (gapMs > 0 ? sleep(gapMs) : null);
  async function page(url, { binary = false } = {}) {
    const r = await fetcher(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${new URL(url).host} → HTTP ${r.status}`);
    return binary ? Buffer.from(await r.arrayBuffer()) : r.text();
  }
  // a PDF's text, through the same tool the report reader uses
  const pdfText = toText || (async (buf) => {
    const file = path.join(os.tmpdir(), `fec-penalty-${process.pid}-${Math.round(now())}.pdf`);
    fs.writeFileSync(file, buf);
    try { return (await run("pdftotext", ["-layout", file, "-"], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })).stdout; } finally { try { fs.unlinkSync(file); } catch { /* gone */ } }
  });
  const abs = (href, base) => new URL(href.replace(/&amp;/g, "&"), base).href;

  // ---- the Registry's minutes: month page → meeting page → the minutes ----
  const putPenalty = db.prepare("INSERT INTO tn_penalty (url, meeting, cases, name, okey, filed_by, section, kind, amount, was, basis, total, violation, quote, sure) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  function storeMinutes(url, pageUrl, text, fallbackDate = "") {
    const m = parseMinutes(text), meeting = m.date || fallbackDate;
    tx(() => {
      db.prepare("DELETE FROM tn_penalty WHERE url = ?").run(url);
      for (const x of m.matters) putPenalty.run(url, meeting, x.cases.join(", "), tidy(x.name).slice(0, 200), orgKey(x.name) || null, x.by || null, x.section.slice(0, 160), x.kind, x.amount, x.was, x.basis, x.total, x.violation || null, x.quote || null, x.sure ? 1 : 0);
      db.prepare("INSERT OR REPLACE INTO tn_minutes VALUES (?, ?, ?, ?, ?, NULL)").run(url, meeting, pageUrl, now(), m.matters.length);
    });
    return m.matters.length;
  }
  // months are worked through newest first; a month is asked again while its minutes may still be posted (they follow the next meeting)
  async function syncMinutes({ budget = 40 } = {}) {
    const seen = get("minutesMonths", {}), today = new Date(now()), months = [];
    for (let y = today.getFullYear(), mo = today.getMonth() + 1; y >= firstYear; mo === 1 ? (y--, mo = 12) : mo--) months.push(`${y}-${String(mo).padStart(2, "0")}`);
    const age = (ym) => (today.getFullYear() - Number(ym.slice(0, 4))) * 12 + today.getMonth() + 1 - Number(ym.slice(5));
    const due = months.filter((ym) => { const s = seen[ym]; return !s || (age(ym) <= 6 && s.open && now() - s.at > 7 * 86_400_000) || (age(ym) <= 1 && now() - s.at > 7 * 86_400_000); });
    let asked = 0, added = 0;
    for (const ym of due) {
      if (asked >= budget) break;
      state.what = `Registry meetings, ${ym}`;
      // a month with nothing on the calendar has no page at all
      let html = "";
      try { html = await page(`${TN}/tref/calendar.${ym}.html`); } catch (e) { if (!/HTTP 404/.test(e.message)) throw e; }
      asked++; await gap();
      const events = [...new Set([...html.matchAll(/href="(?:https?:\/\/www\.tn\.gov)?(\/tref\/calendar\/\d{4}\/\d{1,2}\/\d{1,2}\/[^"#?]+\.html)"/g)].map((m) => m[1]))];
      let open = 0;
      for (const ev of events) {
        const ep = await page(`${TN}${ev}`); asked++; await gap();
        const title = strip((ep.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
        if (!/registry|election finance/i.test(`${title} ${ev}`)) continue; // the calendar also holds the Ethics Commission's meetings
        const link = [...ep.matchAll(/<a[^>]*href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>/gi)].find((m) => /minutes/i.test(strip(m[2])) || /minutes/i.test(decodeURIComponent(m[1])));
        if (!link) { open++; continue; } // not posted yet
        const url = abs(link[1], `${TN}${ev}`);
        if (db.prepare("SELECT 1 FROM tn_minutes WHERE url = ? AND error IS NULL").get(url)) continue;
        try { const d = ev.match(/calendar\/(\d{4})\/(\d{1,2})\/(\d{1,2})\//); added += storeMinutes(url, `${TN}${ev}`, await pdfText(await page(url, { binary: true })), d ? `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}` : ""); }
        catch (e) { db.prepare("INSERT OR REPLACE INTO tn_minutes VALUES (?, ?, ?, ?, 0, ?)").run(url, "", `${TN}${ev}`, now(), e.message.slice(0, 200)); state.errors.push(`minutes ${ym}: ${e.message}`.slice(0, 160)); }
        asked++; await gap();
      }
      seen[ym] = { at: now(), open };
      put("minutesMonths", seen);
    }
    return { asked, added, left: due.length - Object.keys(seen).filter((k) => due.includes(k) && seen[k].at >= state.startedAt).length };
  }
  // ---- who has not filed: the Registry's own lists, one PDF a year for candidates and one for PACs ----
  async function syncDelinquent() {
    const year = new Date(now()).getFullYear(), done = get("delinquentYears", {});
    let lists = 0;
    for (const [kind, url] of [["candidate", `${TN}/tref/tref-candidates/tref-candidate-delinquent-filers.html`], ["pac", `${TN}/tref/tref-pacs/tref-pac-delinquent-filers.html`]]) {
      state.what = `the Registry's list of ${kind === "pac" ? "PACs" : "candidates"} that have not filed`;
      const html = await page(url); await gap();
      const links = [...html.matchAll(/<a[^>]*href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ url: abs(m[1], url), year: (strip(m[2]).match(/\b(20\d\d)\b/) || decodeURIComponent(m[1]).match(/\b(20\d\d)\b/) || [])[1] })).filter((l) => l.year && /delin|deliq/i.test(decodeURIComponent(l.url)));
      for (const l of links) {
        const key = `${kind}:${l.year}`;
        if (Number(l.year) < year - 1 && done[key]) continue; // an old year's list no longer changes
        if (Number(l.year) < year - 3) continue;
        const p = parseDelinquent(await pdfText(await page(l.url, { binary: true }))); await gap();
        tx(() => { const up = db.prepare("INSERT INTO tn_delinquent VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(kind, year, report, name) DO UPDATE SET last_seen = excluded.last_seen"); for (const r of p.rows) up.run(kind, l.year, r.report, tidy(r.name), now(), now()); });
        done[key] = now(); lists++;
      }
    }
    put("delinquentYears", done); put("delinquentAt", now());
    return { lists };
  }
  async function syncDeadlines() {
    let n = 0;
    for (const [who, url] of [["candidate", `${TN}/tref/tref-candidates/tref-candidate-filing-deadlines.html`], ["pac", `${TN}/tref/tref-pacs/tref-pac-filing-deadlines.html`]]) {
      state.what = `the Registry's filing deadlines for ${who === "pac" ? "PACs" : "candidates"}`;
      const rows = parseDeadlines(await page(url)); await gap();
      if (rows.length) tx(() => { const up = db.prepare("INSERT OR REPLACE INTO tn_deadline VALUES (?, ?, ?, ?, ?, ?, ?)"); for (const r of rows) { up.run(who, r.year, r.schedule || (who === "pac" ? "PACs" : ""), r.report, r.due, r.from, r.to); n++; } });
    }
    put("deadlinesAt", now());
    return { deadlines: n };
  }
  // ---- federal ----
  const tnCommittees = () => { const m = new Map(); if (has("fec_committee")) for (const c of db.prepare("SELECT cmte_id id, name FROM fec_committee WHERE state = 'TN' OR cand_id IN (SELECT cand_id FROM fec_candidate WHERE state = 'TN')").all()) m.set(c.id, c.name); return m; };
  async function syncFines() {
    state.what = "the FEC's file of administrative fines";
    const rows = parseFines(await page(FINES_URL));
    tx(() => { const up = db.prepare("INSERT OR REPLACE INTO fec_fine VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"); for (const r of rows) up.run(r.no, r.cmteId, r.name, r.report, r.year, r.amount, r.office, r.state, r.district, r.candidate, r.late, r.paid); });
    put("finesAt", now());
    return { fines: rows.length };
  }
  // a case touches Tennessee when a respondent is a Tennessee committee or candidate on file, by id or by its whole name
  function tennessee(c, ids, namesOf) {
    for (const r of [c.name, ...c.respondents]) { const id = String(r).match(/\b(C\d{8})\b/)?.[1]; if (id && ids.has(id)) return `${ids.get(id)} (${id})`; const k = orgKey(String(r).replace(/\(.*?\)/g, "")); if (k && namesOf.has(k)) return namesOf.get(k); }
    return /\bTennessee\b|\bTenn\.\b/i.test([c.name, ...c.respondents].join(" ")) ? "Tennessee is in a respondent's name" : "";
  }
  async function syncCases({ pages = 60 } = {}) {
    if (!fecFetch) return { cases: 0 };
    const ids = tnCommittees(), namesOf = new Map([...ids].map(([, n]) => [orgKey(n), n]).filter(([k]) => k));
    if (has("fec_candidate")) for (const c of db.prepare("SELECT name FROM fec_candidate WHERE state = 'TN' AND name IS NOT NULL").all()) { const k = orgKey(c.name); if (k) namesOf.set(k, c.name); }
    const up = db.prepare("INSERT OR REPLACE INTO fec_case VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), progress = get("fecCases", {});
    let n = 0, asked = 0;
    for (const type of ["murs", "adrs"]) {
      const p = progress[type] || { from: 0, total: null, full: false };
      // the first time: every case, 200 at a time. After that: the ones opened or closed in the last year.
      const recent = p.full ? { case_min_open_date: new Date(now() - 400 * 86_400_000).toISOString().slice(0, 10) } : {};
      let from = p.full ? 0 : p.from;
      while (asked < pages) {
        state.what = `FEC ${type === "murs" ? "enforcement cases" : "dispute-resolution cases"}, from ${from}`;
        const d = await fecFetch("legal/search/", { type, hits_returned: "200", from_hit: String(from), ...recent }); asked++;
        const list = d[type] || [], total = Number(d[`total_${type}`] ?? d.total_all ?? 0);
        tx(() => { for (const r of list) { const c = caseOf(r), why = tennessee(c, ids, namesOf); up.run(c.type, c.no, c.name, c.opened, c.closed, JSON.stringify(c.respondents), c.penalty, JSON.stringify(c.outcomes), JSON.stringify(c.subjects), c.cycles.join(","), c.url, c.doc, why ? 1 : 0, why || null, now()); n++; } });
        from += list.length;
        if (!p.full) { progress[type] = { from, total, full: !list.length || from >= total }; put("fecCases", progress); }
        if (!list.length || from >= total) break;
        await gap();
      }
    }
    put("casesAt", now());
    return { cases: n, asked };
  }
  async function syncFecDates() {
    if (!fecFetch) return { dates: 0 };
    const year = new Date(now()).getFullYear(), up = db.prepare("INSERT OR REPLACE INTO fec_due VALUES (?, ?, ?, ?)");
    let n = 0;
    for (const y of [year, year + 1]) {
      state.what = `the FEC's reporting dates for ${y}`;
      const d = await fecFetch("reporting-dates/", { report_year: String(y), per_page: "100", sort: "due_date" });
      // the regular reports every committee has; the many state-by-state special election dates are left out
      tx(() => { for (const r of d.results || []) if (r.due_date && /^(Q[123]|YE|M\d{1,2}|MY|12G|30G)$/.test(r.report_type || "")) { up.run(String(y), r.report_type, r.report_type_full || r.report_type, String(r.due_date).slice(0, 10)); n++; } });
      await gap();
    }
    put("fecDatesAt", now());
    return { dates: n };
  }

  // ---- one run: whatever is due, each part on its own so one site being down does not stop the rest ----
  const WEEK = 7 * 86_400_000, dueAt = (k, every = WEEK) => now() - Number(get(k, 0) || 0) > every;
  async function runAll({ force = false, minutes = 40 } = {}) {
    if (state.running) return { running: true };
    Object.assign(state, { running: true, startedAt: now(), finishedAt: null, errors: [], did: {}, what: "" });
    const part = async (name, fn) => { try { state.did[name] = await fn(); } catch (e) { state.errors.push(`${name}: ${e.message}`.slice(0, 200)); } };
    try {
      if (force || dueAt("deadlinesAt", 30 * 86_400_000)) await part("deadlines", syncDeadlines);
      if (force || dueAt("delinquentAt")) await part("not filed", syncDelinquent);
      if (force || dueAt("finesAt")) await part("fines", syncFines);
      if (force || dueAt("casesAt") || !(get("fecCases", {}).murs?.full && get("fecCases", {}).adrs?.full)) await part("cases", () => syncCases());
      if (force || dueAt("fecDatesAt", 30 * 86_400_000)) await part("federal dates", syncFecDates);
      await part("minutes", () => syncMinutes({ budget: minutes }));
    } finally { Object.assign(state, { running: false, finishedAt: now(), what: "" }); put("penaltyRunAt", now()); }
    return { ...state.did, errors: state.errors.slice(0, 6) };
  }
  function status() {
    const months = get("minutesMonths", {}), today = new Date(now()), wanted = (today.getFullYear() - firstYear) * 12 + today.getMonth() + 1;
    return { running: state.running, what: state.what, errors: state.errors.slice(0, 6), lastRunAt: Number(get("penaltyRunAt", 0)) || null,
      minutes: { read: db.prepare("SELECT COUNT(*) n FROM tn_minutes WHERE error IS NULL").get().n, failed: db.prepare("SELECT COUNT(*) n FROM tn_minutes WHERE error IS NOT NULL").get().n, months: Object.keys(months).length, monthsWanted: wanted, from: db.prepare("SELECT MIN(meeting) d FROM tn_minutes WHERE meeting != ''").get().d || "", to: db.prepare("SELECT MAX(meeting) d FROM tn_minutes").get().d || "", matters: db.prepare("SELECT COUNT(*) n FROM tn_penalty").get().n },
      notFiled: { rows: db.prepare("SELECT COUNT(*) n FROM tn_delinquent").get().n, at: Number(get("delinquentAt", 0)) || null }, deadlines: { rows: db.prepare("SELECT COUNT(*) n FROM tn_deadline").get().n, at: Number(get("deadlinesAt", 0)) || null },
      fines: { rows: db.prepare("SELECT COUNT(*) n FROM fec_fine").get().n, at: Number(get("finesAt", 0)) || null }, cases: { rows: db.prepare("SELECT COUNT(*) n FROM fec_case").get().n, tn: db.prepare("SELECT COUNT(*) n FROM fec_case WHERE tn = 1").get().n, at: Number(get("casesAt", 0)) || null, progress: get("fecCases", {}) }, on: settingGet("penaltyAuto") !== "off" };
  }

  // ---- pages ----
  const words = (q) => qstr(q).toUpperCase().replace(/['’.]/g, "").split(/\s+/).filter((w) => w.length > 1).slice(0, 5);
  const PLAIN = (col) => `REPLACE(REPLACE(REPLACE(UPPER(${col}), '''', ''), '’', ''), '.', '')`;
  // state penalties: every matter the minutes record, newest meeting first; standing = the latest word on each case
  app.get("/api/tn/penalties", (req, res) => {
    const where = ["1 = 1"], args = [], w = words(req.query.q), kind = qstr(req.query.kind), year = /^\d{4}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : "", cycle = /^(19|20)\d\d$/.test(qstr(req.query.cycle)) && Number(req.query.cycle) % 2 === 0 ? qstr(req.query.cycle) : "", min = Math.max(0, Number(req.query.min) || 0);
    for (const x of w) { where.push(`(${PLAIN("p.name")} LIKE ? OR p.cases LIKE ?)`); args.push(`%${x}%`, `%${x}%`); }
    if (kind === "money") where.push("p.kind IN ('assessed', 'reduced') AND p.amount > 0"); else if (kind) { where.push("p.kind = ?"); args.push(kind); }
    if (year) { where.push("substr(p.meeting, 1, 4) = ?"); args.push(year); }
    if (cycle && !year) { where.push("substr(p.meeting, 1, 4) IN (?, ?)"); args.push(String(Number(cycle) - 1), cycle); }
    if (min) { where.push("COALESCE(p.total, p.amount, 0) >= ?"); args.push(min); }
    if (req.query.unsure === "1") where.push("p.sure = 0");
    const ws = where.join(" AND "), at = Math.max(0, Number(req.query.offset) || 0);
    const rows = db.prepare(`SELECT p.*, m.page FROM tn_penalty p LEFT JOIN tn_minutes m ON m.url = p.url WHERE ${ws} ORDER BY p.meeting DESC, p.id LIMIT 200 OFFSET ?`).all(...args, at);
    const t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN p.kind = 'assessed' THEN COALESCE(p.total, p.amount, 0) END), 0) assessed, SUM(p.kind = 'assessed') assessedN, SUM(p.kind = 'reduced') reducedN, SUM(p.kind = 'rescinded') rescindedN, SUM(p.sure = 0) unsure FROM tn_penalty p WHERE ${ws}`).get(...args);
    res.json({ cycle, rows: rows.map((r) => ({ id: r.id, meeting: r.meeting, cases: r.cases, name: r.name, by: r.filed_by || "", section: r.section, kind: r.kind, amount: r.amount, was: r.was, basis: r.basis, total: r.total, violation: r.violation || "", quote: r.quote || "", sure: !!r.sure, minutes: r.url, page: r.page })), total: t.n, offset: at,
      totals: { assessed: round(t.assessed), assessedN: t.assessedN || 0, reducedN: t.reducedN || 0, rescindedN: t.rescindedN || 0, unsure: t.unsure || 0 }, kinds: db.prepare("SELECT kind, COUNT(*) n FROM tn_penalty GROUP BY kind ORDER BY n DESC").all(), years: db.prepare("SELECT substr(meeting, 1, 4) y, COUNT(*) n FROM tn_penalty WHERE meeting != '' GROUP BY 1 ORDER BY 1 DESC").all(), status: status() });
  });
  // one name's or one case's history across meetings, oldest first
  app.get("/api/tn/penalties/history", (req, res) => {
    const c = qstr(req.query.case), name = qstr(req.query.name);
    if (!c && !name) return fail(res, 400, "Give a case number or a name.");
    const rows = c ? db.prepare("SELECT * FROM tn_penalty WHERE (', ' || cases || ',') LIKE ? ORDER BY meeting, id").all(`%, ${c},%`) : db.prepare("SELECT * FROM tn_penalty WHERE okey = ? OR UPPER(name) = ? ORDER BY meeting, id").all(orgKey(name) || "~", name.toUpperCase());
    res.json({ rows: rows.map((r) => ({ meeting: r.meeting, cases: r.cases, name: r.name, kind: r.kind, amount: r.amount, was: r.was, basis: r.basis, total: r.total, violation: r.violation || "", quote: r.quote || "", sure: !!r.sure, minutes: r.url })) });
  });
  // the Registry's lists of those who have not filed
  app.get("/api/tn/penalties/notfiled", (req, res) => {
    const kind = qstr(req.query.kind), year = /^\d{4}$/.test(qstr(req.query.year)) ? qstr(req.query.year) : String(new Date(now()).getFullYear()), w = words(req.query.q), where = ["year = ?"], args = [year];
    if (kind === "pac" || kind === "candidate") { where.push("kind = ?"); args.push(kind); }
    for (const x of w) { where.push(`${PLAIN("name")} LIKE ?`); args.push(`%${x}%`); }
    const rows = db.prepare(`SELECT kind, year, report, name, first_seen, last_seen FROM tn_delinquent WHERE ${where.join(" AND ")} ORDER BY kind, report, name LIMIT 2000`).all(...args), latest = Number(get("delinquentAt", 0)) || 0;
    res.json({ year, asOf: latest || null, rows: rows.map((r) => ({ kind: r.kind, report: r.report, name: r.name, since: r.first_seen, still: r.last_seen >= latest - 3_600_000 })), years: db.prepare("SELECT year, COUNT(*) n FROM tn_delinquent GROUP BY year ORDER BY year DESC").all(), source: { candidate: `${TN}/tref/tref-candidates/tref-candidate-delinquent-filers.html`, pac: `${TN}/tref/tref-pacs/tref-pac-delinquent-filers.html` } });
  });
  // federal: fines for late and missing reports, and enforcement cases; tn=1 keeps those that touch Tennessee
  app.get("/api/enforcement/federal", (req, res) => {
    const w = words(req.query.q), onlyTn = req.query.tn !== "0", ids = tnCommittees(), type = qstr(req.query.type), min = Math.max(0, Number(req.query.min) || 0);
    const fw = ["1 = 1"], fa = [], cw = ["1 = 1"], ca = [];
    for (const x of w) { fw.push(`(${PLAIN("name")} LIKE ? OR ${PLAIN("candidate")} LIKE ?)`); fa.push(`%${x}%`, `%${x}%`); cw.push(`(${PLAIN("name")} LIKE ? OR ${PLAIN("respondents")} LIKE ?)`); ca.push(`%${x}%`, `%${x}%`); }
    if (onlyTn) { fw.push("(state = 'TN' OR cmte_id IN (SELECT value FROM json_each(?)))"); fa.push(JSON.stringify([...ids.keys()])); cw.push("tn = 1"); }
    if (min) { fw.push("amount >= ?"); fa.push(min); cw.push("penalty >= ?"); ca.push(min); }
    const fines = type && type !== "af" ? [] : db.prepare(`SELECT * FROM fec_fine WHERE ${fw.join(" AND ")} ORDER BY CAST(year AS INTEGER) DESC, CAST(no AS INTEGER) DESC LIMIT 500`).all(...fa);
    if (type === "mur" || type === "adr") { cw.push("type = ?"); ca.push(type); }
    const cases = type === "af" ? [] : db.prepare(`SELECT * FROM fec_case WHERE ${cw.join(" AND ")} ORDER BY COALESCE(NULLIF(closed, ''), opened) DESC LIMIT 500`).all(...ca);
    res.json({ tn: onlyTn, fines: fines.map((f) => ({ no: f.no, committeeId: f.cmte_id, name: f.name, candidate: f.candidate, state: f.state, report: f.report, year: f.year, amount: f.amount, late: f.late === "L" ? "filed late" : f.late === "N" ? "not filed" : f.late, paid: f.paid === "Y" ? "paid" : f.paid === "N" ? "not paid" : f.paid === "P" ? "partly paid" : f.paid, url: `https://www.fec.gov/data/legal/administrative-fine/${f.no}/` })),
      cases: cases.map((c) => ({ type: c.type, no: c.no, name: c.name, opened: c.opened, closed: c.closed, respondents: JSON.parse(c.respondents || "[]"), penalty: c.penalty, outcomes: JSON.parse(c.outcomes || "[]"), subjects: JSON.parse(c.subjects || "[]"), url: c.url, doc: c.doc, why: c.tn_why || "" })),
      totals: { fines: fines.length, fineAmount: round(fines.reduce((a, f) => a + f.amount, 0)), cases: cases.length, casePenalties: round(cases.reduce((a, c) => a + (c.penalty || 0), 0)) }, status: status() });
  });
  // what is due when, and who is behind
  app.get("/api/tn/calendar", (req, res) => {
    const today = new Date(now()).toISOString().slice(0, 10), from = new Date(now() - 120 * 86_400_000).toISOString().slice(0, 10), to = new Date(now() + 200 * 86_400_000).toISOString().slice(0, 10), year = String(new Date(now()).getFullYear());
    const state = db.prepare("SELECT who, year, schedule, report, due, covers_from f, covers_to t FROM tn_deadline WHERE due BETWEEN ? AND ? ORDER BY due").all(from, to).map((d) => ({ level: "state", who: d.who === "pac" ? "State PACs" : `State candidates${d.schedule ? `: ${d.schedule}` : ""}`, report: d.report, due: d.due, from: d.f, to: d.t, past: d.due < today }));
    const federal = db.prepare("SELECT year, report, name, due FROM fec_due WHERE due BETWEEN ? AND ? ORDER BY due").all(from, to).map((d) => ({ level: "federal", who: /^M\d|^MY/.test(d.report) ? "Federal committees that file monthly" : "Federal committees that file quarterly", report: tidy(d.name || d.report), due: d.due, from: "", to: "", past: d.due < today }));
    // behind, by the Registry's own list
    const latest = Number(get("delinquentAt", 0)) || 0, listed = db.prepare("SELECT kind, report, name, first_seen FROM tn_delinquent WHERE year = ? AND last_seen >= ? ORDER BY kind, report, name").all(year, latest - 3_600_000);
    // behind, among the state accounts followed here: a report whose deadline has passed and that is not on the account's list of reports
    const owed = [];
    if (has("tn_watch") && has("tn_report_list")) for (const a of db.prepare("SELECT w.tn_id id, w.name, (SELECT MAX(kind) FROM tn_entity e WHERE e.tn_id = w.tn_id) kind, (SELECT MAX(fetched_at) FROM tn_report_list l WHERE l.tn_id = w.tn_id) listed FROM tn_watch w").all()) {
      if (!a.listed) continue;
      const have = db.prepare("SELECT report_name n FROM tn_report_list WHERE tn_id = ?").all(a.id).map((r) => String(r.n || "").toLowerCase().replace(/[-\s]+/g, " "));
      const mine = db.prepare("SELECT schedule, report, due FROM tn_deadline WHERE who = ? AND year = ? AND due < ? ORDER BY due").all(a.kind === "pac" ? "pac" : "candidate", year, today).filter((d) => a.kind === "pac" || /august primary and november general/i.test(d.schedule));
      for (const d of mine) { const want = `${d.report} ${year}`.toLowerCase().replace(/[-\s]+/g, " "); if (new Date(a.listed).toISOString().slice(0, 10) > d.due && !have.some((h) => h.startsWith(d.report.toLowerCase().replace(/[-\s]+/g, " ")) && h.includes(year)) && !have.includes(want)) owed.push({ id: a.id, name: a.name, report: d.report, due: d.due, checked: a.listed }); }
    }
    res.json({ today, deadlines: [...state, ...federal].sort((a, b) => a.due.localeCompare(b.due)), notFiled: { asOf: latest || null, rows: listed.map((r) => ({ kind: r.kind, report: r.report, name: r.name, since: r.first_seen })) }, followed: owed, status: status() });
  });
  app.get("/api/tn/penalties/status", (_req, res) => res.json(status()));
  app.post("/api/tn/penalties/sync", (req, res) => { if (state.running) return res.json({ running: true }); runAll({ force: req.body?.all === true, minutes: 80 }).catch((e) => console.warn("[penalties]", e.message)); res.json({ started: true }); });
  app.post("/api/tn/penalties/auto", (req, res) => { settingSet("penaltyAuto", req.body?.on === false ? "off" : "on"); res.json(status()); });

  // every half hour: whatever is due, and a few more months of minutes until the whole run back to the first year is read
  const tick = () => { if (settingGet("penaltyAuto") === "off" || state.running) return; runAll().then((r) => { const did = Object.entries(r).filter(([k, v]) => k !== "errors" && v && Object.values(v).some((n) => n > 0)).map(([k]) => k); if (did.length || r.errors?.length) console.log(`[penalties] checked: ${did.join(", ") || "nothing new"}${r.errors?.length ? `; not answered: ${r.errors.length}` : ""}`); }).catch((e) => console.warn("[penalties]", e.message)); };
  if (background) { setTimeout(tick, Number(process.env.PENALTY_CHECK_MS || 420_000)).unref(); setInterval(tick, 30 * 60_000).unref(); }
  return { runAll, status, storeMinutes, syncMinutes, syncDelinquent, syncDeadlines, syncFines, syncCases, syncFecDates };
}
