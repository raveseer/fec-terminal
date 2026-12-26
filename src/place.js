// The Tennessee pages' one place: all of Tennessee, or the counties picked on the map (PlaceBar.jsx).
// Pure helpers, shared by the bar, the pages and the tests.

// the counties as the map names them, each once, in order
export const cleanPlace = (list, names) => [...new Set((Array.isArray(list) ? list : []).map((n) => { const w = String(n ?? "").trim().replace(/ county$/i, "").toLowerCase(); return names.find((x) => x.toLowerCase() === w); }).filter(Boolean))].sort((a, b) => a.localeCompare(b));
export const samePlace = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
export const placeText = (list) => (!list?.length ? "All of Tennessee" : list.length === 1 ? `${list[0]} County` : list.length <= 3 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]} counties` : `${list.length} counties`);
// what a page sends the server (counties=Knox|Blount), and how the server reads it
export const placeParam = (list) => (list || []).join("|");
export const parsePlace = (s) => String(s ?? "").split("|").map((x) => x.trim()).filter(Boolean);
// A click on the map. By itself it shows that county alone, and the same county again goes back to all of
// Tennessee. While several are being picked it adds the county or takes it away.
export function clickPlace(list, name, several) {
  const on = list.includes(name);
  if (several) return on ? list.filter((n) => n !== name) : [...list, name];
  return on && list.length === 1 ? [] : [name];
}

// Which Tennessee pages the place narrows. true: the page shows only the counties picked. A sentence: the
// page cannot be narrowed, and says so in these words while counties are picked.
const NO_COUNTY = "these records name no county";
export const FOLLOWS = {
  countyvotes: true, local: true, late: true, interests: true, watchdog: true, records: true, results: true, place: true, state: true, dollars: true, review: true,
  // the Money pages: by the giver's county, which is the county of the ZIP code on the gift (server/zipplace.js)
  industries: true, pacs: true, through: true, addresses: true, platforms: true,
  candidate: "a person’s page adds up their accounts wherever the money came from",
  leg: "the app does not hold which legislative districts cover which counties",
  races: "the app does not hold which counties each congressional district covers",
  congress: "votes and disclosure reports are kept by member, not by county",
  money: "it asks the state Registry’s own search, which has no county",
  spent: "it lists what campaigns paid for, and a payment has no giver",
  outside: "outside groups report what they spent on a race, not where their givers live",
  bills: NO_COUNTY, lobby: NO_COUNTY, penalties: NO_COUNTY, paid: NO_COUNTY, directory: NO_COUNTY, filings: NO_COUNTY, registry: NO_COUNTY,
  brief: "it is the weekly email, about what you follow", merge: "donor matches are not kept by county",
};
export const follows = (page) => FOLLOWS[page] === true;
