// Page addresses, kept after the # so the server needs to know nothing about them:
//   #/races?office=H&state=TN&district=01&cycle=2026     #/donors?name=HOME%20DEPOT
//   #/tennessee/candidate?name=Rusty%20Crowe             #/tennessee/local?filer=…
// go() is called when the reader opens something; the browser's Back, Forward, refresh and bookmarks then
// come back through readRoute(). Pages stay mounted, so each one's latest address is remembered and
// returning to it by its tab brings its address back too.

// the sections under Tennessee, in the order and groups the page shows them
export const GROUPS = [
  ["Candidates", [["candidate", "Candidate page"], ["leg", "Legislators"], ["races", "U.S. House and Senate"], ["congress", "Congress"], ["results", "Election results"]]],
  ["Following", [["brief", "Weekly brief"], ["bills", "Bill tracker"]]],
  ["Local", [["local", "Counties and cities"], ["late", "Late money"], ["review", "Review held entries"], ["interests", "Officials’ interests"], ["watchdog", "Audits and investigations"], ["records", "Records requests"], ["merge", "Merge queue"]]],
  ["Search money", [["money", "Gifts and spending"], ["place", "By place"]]],
  ["Follow the money", [["industries", "Industries"], ["pacs", "PAC and caucus money"], ["through", "Donor to PAC to candidate"], ["addresses", "Shared addresses"], ["spent", "What campaigns bought"], ["outside", "Outside spending"], ["platforms", "ActBlue and WinRed"]]],
  ["Public money", [["paid", "Donors and state money"], ["state", "State grants and contracts"], ["dollars", "Federal money"], ["lobby", "Lobbyists"]]],
  ["State filings", [["directory", "Candidates and PACs"], ["filings", "Reports filed"], ["penalties", "Penalties and late filers"], ["registry", "Live state lookup"]]],
];
export const sections = new Map(GROUPS.flatMap(([, list]) => list));
const TOP = { races: "Federal races", candidates: "Federal candidates", donors: "Donors", tennessee: "Tennessee", search: "Search" };
const titleOf = (r) => [r.name || r.donor || r.q, sections.get(r.sub) || TOP[r.view], "Records Terminal"].filter(Boolean).join(" · ");

const last = new Map();
const pageOf = (r) => [r.view, r.sub].filter(Boolean).join("/");
export function hashOf({ view, sub, ...rest }) {
  const q = new URLSearchParams(Object.entries(rest).filter(([, v]) => v !== "" && v != null)).toString();
  return `#/${[view, sub].filter(Boolean).join("/")}${q ? `?${q}` : ""}`;
}
export function readRoute(hash = location.hash) {
  const [p, q] = hash.replace(/^#\/?/, "").split("?"), [view = "", sub = ""] = p.split("/");
  return { ...Object.fromEntries(new URLSearchParams(q || "")), view, sub: sub || (view === "tennessee" ? "candidate" : "") };
}
export function go(route, { replace = false } = {}) {
  const h = hashOf(route);
  last.set(route.view, h); last.set(pageOf(route), h);
  if (location.hash !== h) history[replace ? "replaceState" : "pushState"](null, "", h);
  document.title = titleOf(route);
}
// back to a page by its tab: its latest address, or its plain one
export const visit = (view, sub = "") => go(readRoute(last.get(pageOf({ view, sub })) || hashOf({ view, sub })));
// is this address what that page already shows? (then Back only needs to bring the page forward)
export const isShown = (r) => last.get(pageOf(r)) === hashOf(r);
