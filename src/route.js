// Page addresses, kept after the # so the server needs to know nothing about them:
//   #/races?office=H&state=TN&district=01&cycle=2026     #/donors?name=HOME%20DEPOT
//   #/tennessee/candidate?name=Rusty%20Crowe             #/tennessee/local?filer=…
// go() is called when the reader opens something; the browser's Back, Forward, refresh and bookmarks then
// come back through readRoute(). Pages stay mounted, so each one's latest address is remembered and
// returning to it by its tab brings its address back too.

// The pages under Tennessee, in the order and groups the menu shows them. Five groups, by what the reader is
// after: a person, a county, a trail of money, the state government, or their own work in the app.
// An id that starts with "~" is not a page: it is a small caption inside a group's row, where a group holds
// more than one kind of page. A page keeps its id wherever it sits, so an old address still opens it.
export const GROUPS = [
  ["People", [["candidate", "Find a person"], ["leg", "State legislators"], ["races", "U.S. House and Senate races"], ["congress", "Congress"], ["results", "Election results"]]],
  ["Counties", [["local", "County and city campaigns"], ["countyvotes", "County map: 2026 results"], ["late", "Late money"], ["interests", "Officials’ interests"], ["watchdog", "Audits and investigations"], ["records", "Records requests"]]],
  ["Money", [["~search", "Search"], ["money", "Gifts and spending"], ["place", "By place"], ["industries", "By industry"], ["spent", "What campaigns bought"],
    ["~trace", "Trace"], ["pacs", "PACs and caucuses"], ["through", "Donor to PAC to candidate"], ["addresses", "Shared addresses"], ["outside", "Outside spending"], ["platforms", "ActBlue and WinRed"]]],
  ["State government", [["~capitol", "At the Capitol"], ["bills", "Bill tracker"], ["lobby", "Lobbyists"], ["penalties", "Penalties and late filers"],
    ["~public", "Public money"], ["paid", "Donors the state pays"], ["state", "State grants and contracts"], ["dollars", "Federal money"],
    ["~lists", "The state’s lists"], ["directory", "Candidates and PACs"], ["filings", "Reports filed"], ["registry", "Live state lookup"]]],
  ["Your work", [["brief", "Weekly brief"], ["review", "Review held entries"], ["merge", "Merge queue"]]],
];
export const isPage = ([id]) => !String(id).startsWith("~");
export const pagesOf = (list) => list.filter(isPage);
export const sections = new Map(GROUPS.flatMap(([, list]) => pagesOf(list)));
// a line for each group, shown under the menu so a first visit knows what is in it
export const ABOUT = { People: "One person or one race: who they are, who gives to them, how they vote.", Counties: "County and city campaigns, and what is on file about each county.", Money: "Search the gifts and payments, or trace money through PACs and addresses.",
  "State government": "Bills, lobbyists, penalties, and the public money the state pays out.", "Your work": "What the app sends you, and what waits for your decision." };
const TOP = { races: "Federal races", candidates: "Federal races", donors: "Donors", tennessee: "Tennessee", search: "Search" }; // "candidates" is the same page, listing everyone who filed
const titleOf = (r) => [r.name || r.donor || r.q, r.view === "races" && r.sub === "tracked" ? "Tracked candidates" : sections.get(r.sub) || TOP[r.view], "Records Terminal"].filter(Boolean).join(" · ");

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
