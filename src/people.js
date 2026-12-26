// What a name search found, sorted by person.
//
// A search for a last name brings back campaign accounts of different people: a member of Congress's
// committee, a state senator's account, a county commissioner's. Each account is one box. The page puts the
// boxes under the person they belong to, so that opening a person adds up that person's accounts only.
// A county or city account is found by name alone, so it is a "possible" match until the reader ticks it.
const SMALL = new Set(["of", "for", "the", "and", "to", "in"]);
const UPPER = /^(pac|llc|tn|us|usa|ii|iii|iv|gop|inc)$/i;
export const titleCase = (s) => String(s || "").toLowerCase().split(/(\s+|-)/).map((w, i) => (UPPER.test(w) ? w.toUpperCase() : i > 0 && SMALL.has(w) ? w : w.replace(/^([a-z])/, (m) => m.toUpperCase()).replace(/^Mc([a-z])/, (_, c) => `Mc${c.toUpperCase()}`).replace(/^O'([a-z])/, (_, c) => `O'${c.toUpperCase()}`))).join("");
// "RIVERS, DANA Q., JR." → "Dana Q. Rivers Jr."; a committee's name keeps its order
export function personName(raw) {
  const s = String(raw || "").replace(/\s+/g, " ").trim(), i = s.indexOf(",");
  if (i < 0) return titleCase(s);
  const last = s.slice(0, i).trim();
  let rest = s.slice(i + 1).trim(), suffix = "", m = rest.match(/^(JR|SR|II|III|IV)\.?,?\s+(.*)$/i); // "FOX, JR., PAT" and "ORR, LEE, III"
  if (m) { suffix = m[1]; rest = m[2]; } else if ((m = rest.match(/^(.*?),?\s+(JR|SR|II|III|IV)\.?$/i))) { rest = m[1]; suffix = m[2]; }
  return titleCase(`${rest.replace(/,+$/, "").trim()} ${last}`.trim()) + (suffix ? ` ${/^[js]r$/i.test(suffix) ? `${titleCase(suffix)}.` : suffix.toUpperCase()}` : "");
}
// people are told apart by last name and first initial, as the search itself does
export function personKey(raw) {
  const s = String(raw || "").toUpperCase().replace(/\s+/g, " ").trim();
  if (!s.includes(",")) return s.replace(/[^A-Z0-9]+/g, " ").trim();
  const [l, f = ""] = s.split(",");
  return `${l.trim()}|${f.trim()[0] || ""}`;
}
const SEAT = { H: "U.S. House", S: "U.S. Senate", P: "President" };
export const partyWord = (p) => (/^R/i.test(p || "") ? "Republican" : /^D/i.test(p || "") ? "Democrat" : /^I/i.test(p || "") ? "Independent" : p || "");

// a federal candidacy found by the Tennessee search carries no state (it is Tennessee); one opened from a race list does
const fedLine = (c) => { const st = c.state || "TN"; return `${SEAT[c.office] || c.office || "Federal office"}${c.office === "P" ? "" : c.district && c.district !== "00" ? `, ${st}-${c.district}` : c.office === "S" || c.state ? `, ${st}` : ""}`; };
const stateLine = (s) => (s.kind === "pac" ? "State PAC" : [`State ${/^house/i.test(s.office || "") ? "House" : s.office || "candidate"}`, s.district && `district ${Number(s.district) || s.district}`].filter(Boolean).join(", "));
const localLine = (f) => `${titleCase(f.office || "county or city office")}, ${f.county} County`;
// found: { federal: [{ candId, name, office, district, party, cycles, committees: [{ id, name, role }] }],
//          state: [{ tnId, name, kind, office, district, party, years }], local: [{ filerId, name, office, county }] }
// → [{ key, name, first, party, lines, federal, state, local, sure }], people with a federal or state account first
export function groupPeople(found) {
  const map = new Map();
  const at = (name) => { const k = personKey(name), n = personName(name); return map.get(k) || map.set(k, { key: k, name: n, first: n.split(" ")[0], party: "", lines: [], federal: [], state: [], local: [] }).get(k); };
  for (const c of found?.federal || []) { const p = at(c.name); p.federal.push(c); p.party ||= c.party || ""; p.lines.push(fedLine(c)); }
  for (const s of found?.state || []) { const p = at(s.name); p.state.push(s); p.party ||= s.party || ""; p.lines.push(stateLine(s)); }
  for (const f of found?.local || []) { const p = at(f.name); p.local.push(f); p.lines.push(localLine(f)); }
  return [...map.values()].map((p) => ({ ...p, lines: [...new Set(p.lines)], sure: p.federal.length + p.state.length > 0 })).sort((a, b) => Number(b.sure) - Number(a.sure));
}
// which boxes start ticked: each person's main federal committee and newest state account. A county account,
// found by name only, starts ticked only for a person who has nothing else.
export function defaultTicks(people) {
  const fed = {}, state = {}, local = {};
  for (const p of people || []) {
    for (const pc of p.federal[0]?.committees || []) if (pc.role === "principal") fed[pc.id] = true;
    if (p.state[0]) state[p.state[0].tnId] = true;
    if (!p.sure && p.local[0]) local[p.local[0].filerId] = true;
  }
  return { fed, state, local };
}
// the ticked boxes of one person, and nobody else's
export function ticksOf(p, sel) {
  const pick = (ids, map) => Object.fromEntries(ids.filter((id) => map?.[id]).map((id) => [id, true]));
  return { fed: pick((p?.federal || []).flatMap((c) => c.committees.map((pc) => pc.id)), sel.fed), state: pick((p?.state || []).map((s) => s.tnId), sel.state), local: pick((p?.local || []).map((f) => f.filerId), sel.local) };
}
// what the open page is about: the offices of the accounts that are ticked, not of every account found by name
export function linesOf(p, sel) {
  const t = ticksOf(p, sel), out = [...(p?.federal || []).filter((c) => c.committees.some((pc) => t.fed[pc.id])).map(fedLine), ...(p?.state || []).filter((s) => t.state[s.tnId]).map(stateLine), ...(p?.local || []).filter((f) => t.local[f.filerId]).map(localLine)];
  return out.length ? [...new Set(out)] : p?.lines || [];
}
// A federal candidate opened from a race list, a map or a race's results, as the Tennessee search would have
// found them: one candidacy with the committees given. With no committee there is nothing to add up, and the
// page says so instead of asking for donors of nothing.
export function fedFound(c, committees, cycle = "") {
  return { q: c.name, stored: true, notes: [], state: [], local: [], fedOnly: c,
    federal: [{ candId: c.candId, name: c.name, office: c.office, state: c.state || "", district: c.district || "", party: c.party || "", cycles: [String(c.cycle || cycle || "")].filter(Boolean), committees: committees || [] }] };
}
// is any account ticked at all?
export const anyTick = (sel) => [sel?.fed, sel?.state, sel?.local].some((m) => Object.values(m || {}).some(Boolean));
export const tickCount = (p, sel) => { const t = ticksOf(p, sel); return Object.keys(t.fed).length + Object.keys(t.state).length + Object.keys(t.local).length; };
// the person whose boxes are ticked (the page that is open), if any
export const openPersonOf = (people, sel) => (people || []).find((p) => tickCount(p, sel) > 0) || null;
// The list of people again, after one person's page was open: that person's boxes stay as the reader left them,
// and everyone else's are ticked as when first found, so each person's page can be opened straight away.
export function restoreTicks(people, sel) {
  const first = defaultTicks(people), out = { fed: {}, state: {}, local: {} };
  for (const p of people || []) { const t = ticksOf(p, tickCount(p, sel) ? sel : first); Object.assign(out.fed, t.fed); Object.assign(out.state, t.state); Object.assign(out.local, t.local); }
  return out;
}
