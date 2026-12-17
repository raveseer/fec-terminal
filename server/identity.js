// Donor identity matching — decides when two differently-written donor records are the same donor.
//
// The stored donor_key is "NORMALIZED NAME|STATE", so "SMITH, JOHN", "SMITH, JOHN MR." and
// "SMITH, JOHN A" are three donors. Two rules merge them, deliberately conservative:
//   strict: same surname + same given names once courtesy titles are dropped + same state
//           ("HASLAM, JAMES A. III" = "HASLAM, JAMES A. MR. III")
//   loose:  same surname + same FIRST name + same suffix + same 5-digit ZIP, and middle initials
//           that don't conflict ("SMITH, JOHN" = "SMITH, JOHN A" in 37660). A record with no middle
//           initial only joins an initialed one when that ZIP has exactly ONE such initial —
//           "MICHAEL A", "MICHAEL C" and "MICHAEL N" at one address stay three people, and a bare
//           "MICHAEL" there stays on its own rather than gluing them together.
// Organizations (anything that isn't LAST, FIRST) match on name with corporate/PAC suffixes removed.
// Father/son pairs (JR vs SR / II vs III) never merge, and nothing merges on name alone.

const TITLES = new Set(["MR", "MRS", "MS", "MISS", "DR", "HON", "REV", "SEN", "REP", "GOV", "JUDGE", "MD", "DDS", "PHD", "ESQ", "CPA", "DO"]);
const SUFFIXES = new Set(["JR", "SR", "II", "III", "IV", "V"]);
const ORG_TAIL = /\s+(INCORPORATED|INC|LLC|L L C|CORPORATION|CORP|COMPANY|CO|LTD|LP|LLP|PLLC|PLC|PC|PA|POLITICAL ACTION COMMITTEE|PAC|FEDERAL PAC|FED PAC)$/;
const CORPORATE = /^(LLC|L L C|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|LTD|LP|L P|LLP|PLLC|PLC|PC|P C|PA|PAC|USA|THE|NA)( (LLC|INC|LP|LTD|PAC|THE))*$/; // what follows the comma in "AMAZON SERVICES, LLC"
const clean = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9, ]/g, " ").replace(/\s+/g, " ").trim();

// -> { person, last, first, given, suffix } | { person: false, org }
export function parseDonorName(name) {
  const c = clean(name);
  const comma = c.indexOf(",");
  if (comma <= 0 || CORPORATE.test(c.slice(comma + 1).replace(/,/g, " ").replace(/\s+/g, " ").trim())) {
    let org = c.replace(/,/g, " ").replace(/\s+/g, " ").trim();
    for (let i = 0; i < 3; i++) org = org.replace(ORG_TAIL, "").trim();
    return { person: false, org: org.replace(/^THE /, "") };
  }
  const last = c.slice(0, comma).replace(/,/g, " ").trim();
  const rest = c.slice(comma + 1).replace(/,/g, " ").split(" ").filter(Boolean);
  let suffix = "";
  const given = [];
  for (const t of rest) {
    if (TITLES.has(t)) continue;
    if (SUFFIXES.has(t)) { suffix = t; continue; }
    given.push(t);
  }
  // "SMITH JR, JOHN" — suffix written with the surname
  const lp = last.split(" ");
  let surname = last;
  if (lp.length > 1 && SUFFIXES.has(lp[lp.length - 1])) { suffix = suffix || lp.pop(); surname = lp.join(" "); }
  if (!surname || !given.length) return { person: false, org: c.replace(/,/g, " ").replace(/\s+/g, " ").trim() };
  return { person: true, last: surname, first: given[0], given: given.join(" "), suffix };
}

// Matching keys for one record. Two records are the same donor when they share any key.
// `initials` (optional): Map of loose-base → Set of middle initials seen there, from looseBase().
export function identityKeys({ name, state = "", zip = "" }, initials = null) {
  const p = parseDonorName(name);
  const st = String(state || "").toUpperCase().trim();
  if (!p.person) return p.org ? [`O|${p.org}`] : [];
  const keys = [`S|${p.last}|${p.given}|${p.suffix}|${st}`];
  const base = looseBase({ name, zip }, p);
  if (base) {
    let mi = middleInitial(p);
    if (!mi) { const seen = initials?.get(base); mi = seen && seen.size === 1 ? [...seen][0] : ""; }
    keys.push(`L|${base}|${mi}`);
  }
  return keys;
}
const middleInitial = (p) => (p.given.split(" ")[1] || "").slice(0, 1);
export function looseBase({ name, zip = "" }, parsed = null) {
  const p = parsed || parseDonorName(name);
  const z = /^\d{5}/.test(String(zip || "")) ? String(zip).slice(0, 5) : "";
  return p.person && z ? `${p.last}|${p.first}|${p.suffix}|${z}` : "";
}

// Union-find merge of donor groups. `groups` items need { name, state|st, zip }; `combine(into, from)`
// folds one group into another. Returns the merged list; each survivor gets `variants` (count of
// source records) and keeps the fields of its largest member.
// Two additions for county and city donors, most of whom are a bare name on a report:
//   g.zipOnly   this record may join another only on name AND ZIP, never on name and state
//   links       pairs of record references ([ref, ref]) a person has confirmed as the same donor;
//               each group lists its own in g.refs
export function mergeDonorGroups(groups, { weight = (g) => g.total || 0, combine, links = [] } = {}) {
  const parent = groups.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const seen = new Map();
  const initials = new Map(); // loose base → middle initials present, so bare names only join an unambiguous one
  for (const g of groups) {
    const p = parseDonorName(g.name);
    const base = looseBase({ name: g.name, zip: g.zip }, p);
    const mi = p.person ? middleInitial(p) : "";
    if (base && mi) (initials.get(base) || initials.set(base, new Set()).get(base)).add(mi);
  }
  groups.forEach((g, i) => {
    for (const k of identityKeys({ name: g.name, state: g.state ?? g.st, zip: g.zip }, initials)) {
      if (g.zipOnly && !k.startsWith("L|")) continue;
      const j = seen.get(k);
      if (j == null) seen.set(k, i);
      else { const a = find(i), b = find(j); if (a !== b) parent[a] = b; }
    }
  });
  if (links.length) {
    const at = new Map();
    groups.forEach((g, i) => { for (const r of g.refs || []) at.set(r, i); });
    for (const [x, y] of links) { const i = at.get(x), j = at.get(y); if (i == null || j == null) continue; const a = find(i), b = find(j); if (a !== b) parent[a] = b; }
  }
  const buckets = new Map();
  groups.forEach((g, i) => { const r = find(i); (buckets.get(r) || buckets.set(r, []).get(r)).push(g); });
  const out = [];
  for (const members of buckets.values()) {
    members.sort((a, b) => weight(b) - weight(a));
    const head = { ...members[0], variants: members.length, names: [...new Set(members.map((m) => m.name))] };
    for (const m of members.slice(1)) combine(head, m);
    out.push(head);
  }
  return out;
}

// Canonicalize employer strings for the variants rollup: the FEC file is full of
// "SELF" / "SELF-EMPLOYED" / "SELF EMPLOYED" fragmentation, and suffix noise (INC/LLC/CORP).
export function normalizeEmployerName(v) {
  let s = String(v || "").toUpperCase().replace(/[^A-Z0-9& ]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return "(blank)";
  if (/^(SELF|SELF EMPLOYED|SELFEMPLOYED|SELF EMP(LOYED)?|OWNER OPERATOR)$/.test(s)) return "SELF-EMPLOYED";
  if (/^(NONE|NOT EMPLOYED|UNEMPLOYED|N A|NA|NOT APPLICABLE|NO EMPLOYER)$/.test(s)) return "NOT EMPLOYED";
  if (/^(RETIRED|RETIREE|RETIRED RETIRED)$/.test(s)) return "RETIRED";
  if (/^(HOMEMAKER|HOUSEWIFE|HOMEMAKER HOMEMAKER)$/.test(s)) return "HOMEMAKER";
  if (/^(STUDENT)$/.test(s)) return "STUDENT";
  // strip trailing corporate suffixes (repeat for "X CO INC" style doubles)
  for (let i = 0; i < 2; i++) s = s.replace(/\s+(INCORPORATED|INC|LLC|L L C|CORPORATION|CORP|COMPANY|CO|LTD|LP|LLP|PLLC|PLC|PC|PA)$/, "").trim();
  return s || "(blank)";
}
