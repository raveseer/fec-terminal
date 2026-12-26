// The giver's county, for the Money pages that follow the Tennessee map.
// A gift is placed by the ZIP code its report prints, using the Census list of which county each Tennessee
// ZIP code lies in (kept in settings as tnZipCounty). Three things are never guessed:
//   no ZIP code on the gift      its county cannot be told
//   a Tennessee ZIP code (370 to 385) that is not on the list: its county cannot be told either
//   any other ZIP code           the giver is outside Tennessee
//   a ZIP code that crosses a county line is counted in the county holding most of its land, and the page says so
// A page that is narrowed to counties says how much it left out for each of these reasons.
import { TN_COUNTIES } from "./counties.js";
import { countiesOf } from "./place.js";

export const NO_ZIP = "", OUTSIDE = "~out";
const round = (v) => Math.round((Number(v) || 0) * 100) / 100;
const CODE = new Map(Object.entries(TN_COUNTIES).map(([f, n]) => [n.toLowerCase(), f]));

// the county code of a ZIP code: "" when its county cannot be told, "~out" when it is not a Tennessee ZIP code.
// With no list on file yet nothing can be placed, so everything is "".
export function countyOfZip(zc, zip) {
  const z = String(zip ?? "").slice(0, 5);
  if (!/^\d{5}$/.test(z) || !zc || !Object.keys(zc).length) return NO_ZIP;
  return zc[z] || (/^(37\d|38[0-5])/.test(z) ? NO_ZIP : OUTSIDE);
}
// what a page asked for (counties=Knox|Blount) → { set, codes, names, key }, or null for all of Tennessee
export function placeAsked(v) {
  const codes = [...new Set(countiesOf(v).map((n) => CODE.get(n.toLowerCase())).filter(Boolean))].sort();
  return codes.length ? { set: new Set(codes), codes, names: codes.map((c) => TN_COUNTIES[c]).sort(), key: codes.join(",") } : null;
}
// the ZIP codes counted in a place
export const zipsOf = (zc, place) => Object.entries(zc || {}).filter(([, f]) => place.set.has(f)).map(([z]) => z).sort();
// Rows that each carry a county code (co) and a sum: the ones in the place, and what was left out and why.
export function splitByPlace(rows, place, amount = (r) => r.total, count = (r) => r.n || 1) {
  if (!place) return { rows, place: null };
  const keep = [], off = { elsewhere: { total: 0, n: 0 }, outside: { total: 0, n: 0 }, noZip: { total: 0, n: 0 } };
  let total = 0, n = 0;
  for (const r of rows) {
    const co = r.co ?? NO_ZIP;
    if (place.set.has(co)) { keep.push(r); total += amount(r); n += count(r); continue; }
    const b = co === NO_ZIP ? off.noZip : co === OUTSIDE ? off.outside : off.elsewhere;
    b.total += amount(r); b.n += count(r);
  }
  for (const b of Object.values(off)) b.total = round(b.total);
  return { rows: keep, place: { counties: place.names, total: round(total), n, ...off } };
}
// the Census ZIP-to-county file → { map: zip → the county holding most of it, cross: zip → every county it touches }
// (a county outside Tennessee is "~out"). Only ZIP codes that touch more than one county are in `cross`.
export function readZipCounties(text) {
  const best = {}, all = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const c = line.split("|"), zip = c[1], county = c[9], land = Number(c[16]) || 0;
    if (!/^\d{5}$/.test(zip || "") || !/^\d{5}$/.test(county || "")) continue;
    const tn = county.startsWith("47"), code = tn ? county.slice(2) : OUTSIDE;
    (all[zip] ||= new Map()).set(code, (all[zip].get(code) || 0) + land);
    if (tn && (!best[zip] || land > best[zip].land)) best[zip] = { fips: code, land };
  }
  const map = Object.fromEntries(Object.entries(best).map(([z, v]) => [z, v.fips])), cross = {};
  for (const z of Object.keys(map)) { const touched = [...all[z]].filter(([, land]) => land > 0).map(([code]) => code); if (touched.length > 1) cross[z] = touched.sort(); }
  return { map, cross };
}
