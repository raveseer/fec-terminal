import test from "node:test";
import assert from "node:assert/strict";
import { groupPeople, defaultTicks, restoreTicks, ticksOf, tickCount, openPersonOf, linesOf, personName, personKey, titleCase, partyWord } from "../src/people.js";

// one last name, three people: a member of Congress, a state senator who also has a county account, and a
// county account under a short first name (invented names)
const found = {
  federal: [{ candId: "H0TN01001", name: "RIVERS, DANA", office: "H", district: "01", party: "REP", cycles: ["2026", "2024"], committees: [{ id: "C1", name: "DANA FOR CONGRESS", role: "principal" }, { id: "C2", name: "RIVERS VICTORY FUND", role: "joint fundraising, transfers in" }] }],
  state: [{ tnId: "9", name: "RIVERS, ROBERT", kind: "candidate", office: "Senate", district: "04", party: "Republican", years: ["2028"] }, { tnId: "8", name: "RIVERS, ROBERT", kind: "candidate", office: "Senate", district: "04", party: "Republican", years: ["2024"] }],
  local: [{ filerId: "F1", name: "Rivers, Robert", office: "COUNTY COMMISSION", county: "Pickett" }, { filerId: "F2", name: "Rivers, Bob", office: "ALDERMAN", county: "Pickett" }],
};

test("names are written the way a person reads them", () => {
  assert.deepEqual([personName("RIVERS, DANA Q."), personName("FOX, JR., PAT"), personName("McSTONE, CARLA"), personName("ORR, LEE, III"), personName("DANA FOR CONGRESS"), personName("MADE UP BUILDERS PAC")],
    ["Dana Q. Rivers", "Pat Fox Jr.", "Carla McStone", "Lee Orr III", "Dana for Congress", "Made Up Builders PAC"]);
  assert.deepEqual([personKey("RIVERS, DANA Q."), personKey("Rivers,  Dee"), personKey("Made Up PAC"), titleCase("O'STONE-ASH"), partyWord("REP"), partyWord("Democrat"), partyWord("")], ["RIVERS|D", "RIVERS|D", "MADE UP PAC", "O'Stone-Ash", "Republican", "Democrat", ""]);
});

test("accounts are put under the person they belong to", () => {
  const people = groupPeople(found);
  assert.deepEqual(people.map((p) => [p.name, p.first, p.sure, p.federal.length, p.state.length, p.local.length]), [["Dana Rivers", "Dana", true, 1, 0, 0], ["Robert Rivers", "Robert", true, 0, 2, 1], ["Bob Rivers", "Bob", false, 0, 0, 1]]);
  assert.deepEqual(people.map((p) => p.lines), [["U.S. House, TN-01"], ["State Senate, district 4", "County Commission, Pickett County"], ["Alderman, Pickett County"]]);
  assert.deepEqual(people.map((p) => p.party), ["REP", "Republican", ""]);
  assert.deepEqual(groupPeople(null), []);
  const away = groupPeople({ federal: [{ candId: "H6KY01001", name: "FOX, PAT", office: "H", district: "01", state: "KY", party: "DEM", cycles: ["2026"], committees: [] }, { candId: "S6KY00001", name: "ORR, LEE", office: "S", district: "", state: "KY", party: "REP", cycles: ["2026"], committees: [] }, { candId: "S6TN00001", name: "STONE, CARLA", office: "S", district: "00", party: "REP", cycles: ["2026"], committees: [] }], state: [], local: [] });
  assert.deepEqual(away.map((p) => p.lines[0]), ["U.S. House, KY-01", "U.S. Senate, KY", "U.S. Senate, TN"], "a seat is named with its own state");
});

test("what starts ticked, and that opening a person never adds in someone else's account", () => {
  const people = groupPeople(found), ticks = defaultTicks(people);
  assert.deepEqual(ticks, { fed: { C1: true }, state: { 9: true }, local: { F2: true } }, "the main committee, the newest state account; a name-only county account only for a person with nothing else");
  const [dana, robert, bob] = people;
  assert.deepEqual(ticksOf(robert, ticks), { fed: {}, state: { 9: true }, local: {} }, "the member of Congress is not added to the state senator");
  assert.deepEqual(ticksOf(dana, ticks), { fed: { C1: true }, state: {}, local: {} });
  assert.deepEqual(ticksOf(bob, ticks), { fed: {}, state: {}, local: { F2: true } });
  const more = { ...ticks, state: { 9: true, 8: true }, local: { F1: true } };
  assert.deepEqual([tickCount(robert, more), tickCount(dana, more), tickCount(bob, more)], [3, 1, 0]);
  assert.equal(openPersonOf(people, ticksOf(robert, more)).name, "Robert Rivers");
  assert.equal(openPersonOf(people, { fed: {}, state: {}, local: {} }), null);
  assert.deepEqual(linesOf(robert, ticks), ["State Senate, district 4"], "the page's heading names only the offices of the ticked accounts");
  assert.deepEqual(linesOf(robert, more), ["State Senate, district 4", "County Commission, Pickett County"]);
});

test("back at the list of people, everyone can be opened again", () => {
  const people = groupPeople(found), ticks = defaultTicks(people), [dana, robert, bob] = people;
  const open = ticksOf(robert, { ...ticks, state: { 9: true, 8: true }, local: { F1: true } }); // Robert's page, with two more of his boxes ticked
  assert.deepEqual([tickCount(dana, open), tickCount(bob, open)], [0, 0], "while his page is open nobody else's box is ticked");
  const again = restoreTicks(people, open);
  assert.deepEqual(again, { fed: { C1: true }, state: { 9: true, 8: true }, local: { F1: true, F2: true } }, "his boxes as he left them, the others as first found");
  assert.deepEqual([tickCount(dana, again), tickCount(robert, again), tickCount(bob, again)], [1, 3, 1]);
  assert.deepEqual(restoreTicks(people, { fed: {}, state: {}, local: {} }), ticks, "nothing ticked: the first ticks again");
  assert.deepEqual(restoreTicks(null, ticks), { fed: {}, state: {}, local: {} });
});

test("a federal candidate opened by name alone still gets a page: with a committee it adds it up, with none it says so", async () => {
  const { fedFound, anyTick } = await import("../src/people.js");
  const c = { candId: "H6TN00901", name: "RIVERS, DANA", party: "Republican", office: "H", state: "TN", district: "01", cycle: "2026" };
  // the committee the stored FEC files name for them: its box starts ticked, so the page has donors to ask for
  const withOne = fedFound(c, [{ id: "C00000901", name: "RIVERS FOR CONGRESS", role: "principal" }, { id: "C00000903", name: "RIVERS VICTORY FUND", role: "joint fundraising" }]);
  const people = groupPeople(withOne), ticks = defaultTicks(people);
  assert.deepEqual([people.length, people[0].name, people[0].lines], [1, "Dana Rivers", ["U.S. House, TN-01"]]);
  assert.deepEqual(ticks, { fed: { C00000901: true }, state: {}, local: {} });
  assert.equal(anyTick(ticks), true);
  assert.deepEqual([withOne.fedOnly.candId, withOne.federal[0].cycles], ["H6TN00901", ["2026"]]);
  // no committee anywhere: one person, nothing ticked, so the page must not ask the server to add up nothing
  const none = fedFound(c, []), nobody = defaultTicks(groupPeople(none));
  assert.deepEqual([groupPeople(none).length, nobody, anyTick(nobody)], [1, { fed: {}, state: {}, local: {} }, false]);
  assert.equal(openPersonOf(groupPeople(none), nobody), null);
  assert.deepEqual(fedFound({ candId: "S6TN00001", name: "FOX, PAT", office: "S", state: "TN" }, null, "2026").federal[0], { candId: "S6TN00001", name: "FOX, PAT", office: "S", state: "TN", district: "", party: "", cycles: ["2026"], committees: [] });
  assert.deepEqual([anyTick(null), anyTick({ fed: { C1: false } }), anyTick({ fed: {}, state: {}, local: { F1: true } })], [false, false, true]);
});
