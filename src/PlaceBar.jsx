// One place for every Tennessee page, and the one map it is picked on. Nothing picked is all of Tennessee;
// one county or several narrow every page that holds records by county (place.js lists which). The map can
// be coloured by one kind of record at a time. Its figures come from the app's own store
// (server/countyfile.js, server/results.js): opening it or picking a county asks nothing of the web.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { fmtUSD, fmtUSDshort, fmtNum, getJSON } from "./lib.js";
import { plural } from "./parts.jsx";
import TN from "./maps/tn-counties.json";
import { SEAT_FILL, seatFill, pctText, dayText } from "./Results.jsx";
import { cleanPlace, samePlace, placeText, clickPlace, FOLLOWS } from "./place.js";

export const COUNTIES = [...TN.counties].sort((a, b) => a.name.localeCompare(b.name));
const NAMES = COUNTIES.map((c) => c.name), FIPS = new Map(COUNTIES.map((c) => [c.name, c.fips]));
export const fipsOf = (name) => FIPS.get(name) || "";
export const nameOfFips = (fips) => COUNTIES.find((c) => c.fips === String(fips))?.name || "";

// ---- the place: kept for this visit, so a reload keeps it and a new visit starts with all of Tennessee ----
const KEY = "tn-place";
let place = (() => { try { return cleanPlace(JSON.parse(sessionStorage.getItem(KEY) || "[]"), NAMES); } catch { return []; } })();
const subs = new Set(), subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
export const getPlace = () => place;
export function setPlace(list) {
  const v = cleanPlace(list, NAMES);
  if (samePlace(v, place)) return;
  place = v;
  try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private mode: kept until the page is closed */ }
  for (const f of subs) f();
}
// [counties, setCounties]: an empty list is all of Tennessee
export const usePlace = () => [useSyncExternalStore(subscribe, getPlace), setPlace];

// ---- what the map shows: its colouring and, for the vote, the election. Shared with the county page. ----
let view = { layer: "reports", election: "" };
const viewSubs = new Set(), viewSubscribe = (f) => { viewSubs.add(f); return () => viewSubs.delete(f); };
export const setMapView = (next) => { const v = { ...view, ...next }; if (v.layer === view.layer && v.election === view.election) return; view = v; for (const f of viewSubs) f(); };
export const useMapView = () => [useSyncExternalStore(viewSubscribe, () => view), setMapView];

// ---- every county's figures, read once and shared ----
let rows = null, asking = null;
const rowSubs = new Set();
export function useCountyRows(want = true) {
  const d = useSyncExternalStore((f) => { rowSubs.add(f); return () => rowSubs.delete(f); }, () => rows);
  useEffect(() => { if (want && !rows && !asking) asking = getJSON("/api/tn/county/map").then((x) => { rows = x; for (const f of rowSubs) f(); }).catch(() => { /* the map still picks counties */ }).finally(() => { asking = null; }); }, [want]);
  return d;
}

// a day as words; a bare year or anything else as it stands
export const when = (s) => dayText(s) || String(s || "");
// One hue, four steps, for "how much is on file": the lightest step is the least in the light theme and the
// darkest is the least in the dark theme (styles.js swaps them), so more always stands further from the page.
export const STEP = ["var(--panel3)", "var(--seq1)", "var(--seq2)", "var(--seq3)", "var(--seq4)"];
const REQUEST = { tosend: "chosen, not sent yet", sent: "sent", answered: "answered", received: "marked received" };
// What the map can be coloured by. `bin` gives a county's step (0 is the neutral "nothing"), `steps` names
// the steps for the key, `say` is the sentence shown for a county under the map and in the list.
export const LAYERS = [
  { id: "reports", label: "Campaign reports", about: "Where each county’s campaign finance reports stand in this app, for county and city races.",
    steps: [[0, "Nothing on file"], [1, "Records request under way"], [3, "On file, nothing recent"], [4, "Read online and current"]],
    bin: (c) => [0, 1, 3, 4][c.reports.level],
    say: (c) => {
      const r = c.reports;
      if (r.level === 3) return `${plural(r.n, "report")} on file${r.newest ? `, newest ${when(r.newest)}` : ""}; read from the county’s ${r.how === "site" ? "own site" : "filing site"}`;
      if (r.level === 2) return r.how === "uploaded" ? `${plural(r.n, "report")} on file, uploaded by you` : `${plural(r.n, "report")} on file, nothing since ${when(r.newest) || "an earlier year"}`;
      if (r.level === 1) return `nothing on file yet; records request ${REQUEST[r.how] || r.how}`;
      return r.how === "empty" ? "nothing on file; its filing site lists no reports" : r.how === "ignored" ? "nothing on file; left out of the records requests" : "no campaign reports on file";
    } },
  { id: "audits", label: "Audit findings", about: "Findings in each county’s newest audit by the Tennessee Comptroller.",
    steps: [[0, "No audit summary on file"], [1, "No findings"], [2, "1 or 2"], [3, "3 to 5"], [4, "6 or more"]],
    bin: (c) => (!c.audit ? 0 : c.audit.findings === 0 ? 1 : c.audit.findings <= 2 ? 2 : c.audit.findings <= 5 ? 3 : 4),
    say: (c) => (c.audit ? `${c.audit.year} audit: ${c.audit.findings ? plural(c.audit.findings, "finding") : "no findings"}` : "no audit summary on file") },
  { id: "investigations", label: "Investigations", about: "The Comptroller’s investigation reports that name each county.",
    steps: [[0, "None"], [1, "1 or 2"], [2, "3 to 5"], [3, "6 to 9"], [4, "10 or more"]],
    bin: (c) => (!c.investigations ? 0 : c.investigations <= 2 ? 1 : c.investigations <= 5 ? 2 : c.investigations <= 9 ? 3 : 4),
    say: (c) => (c.investigations ? `${plural(c.investigations, "investigation report")}${c.newestInvestigation ? `, newest ${when(c.newestInvestigation)}` : ""}` : "no investigation report names it") },
  { id: "grants", label: "State grants", about: "The state’s economic-development grants to projects in each county.",
    steps: [[0, "None listed"], [1, "Under $1 million"], [2, "$1 to 5 million"], [3, "$5 to 25 million"], [4, "$25 million or more"]],
    bin: (c) => (!c.grants.n ? 0 : c.grants.total < 1e6 ? 1 : c.grants.total < 5e6 ? 2 : c.grants.total < 25e6 ? 3 : 4),
    say: (c) => (c.grants.n ? `${plural(c.grants.n, "state grant")}, ${fmtUSDshort(c.grants.total)} in all` : "no grant on the state’s list") },
  { id: "votes", label: "2026 vote", about: "Who led in each county, by the certified count." },
];
export const layerOf = (id) => LAYERS.find((l) => l.id === id) || LAYERS[0];
export const Swatch = ({ fill }) => <i style={{ display: "inline-block", width: 14, height: 10, background: fill, borderRadius: 2, marginRight: 5, border: "1px solid var(--line)" }} />;
const sel = { background: "var(--ink)", color: "var(--bone)", border: "1px solid var(--line)", padding: "6px 10px", fontSize: 13, borderRadius: "var(--radius-sm)" };

// What a Money page left out when it is narrowed to counties, in words. `info` is the `place` part of the page's
// answer: what is shown, and the sums left out because the giver is in another Tennessee county, outside
// Tennessee, or has no ZIP code on the report. It also says how much rests on ZIP codes that cross a county line.
// what: the things added up ("gifts", or "addresses" on the shared-address page).
export function PlaceNote({ info, cycle = "", what = "gifts" }) {
  const key = (info?.counties || []).join("|"), [x, setX] = useState(null);
  useEffect(() => { if (!key) { setX(null); return undefined; } let live = true; getJSON(`/api/tn/place/crossing?${new URLSearchParams({ counties: key, cycle: cycle || "" })}`).then((r) => { if (live) setX(r); }).catch(() => { if (live) setX(null); }); return () => { live = false; }; }, [key, cycle]);
  if (!info) return null;
  const where = placeText(info.counties), part = (b, words) => (b && b.n > 0 ? `${fmtUSD(b.total)} ${words}` : null);
  const left = [part(info.elsewhere, "from other Tennessee counties"), part(info.outside, "from outside Tennessee"), part(info.noZip, "with no ZIP code on the report, or one the Census list does not have, so its county cannot be told")].filter(Boolean);
  return (
    <div className="tx-note" role="note" style={{ border: "1px solid var(--brass)", borderRadius: "var(--radius-sm)", padding: "8px 12px", color: "var(--bone)" }}>
      <b>{where} only.</b>{" "}
      {info.whole != null ? <>Of the {fmtUSD(info.whole)} traced through PACs to named donors statewide, {fmtUSD(info.total)} came from givers with a ZIP code here.</>
        : <>{fmtUSD(info.total)} in {plural(info.n, what === "addresses" ? "gift" : "gift")} from {what === "addresses" ? "addresses" : "givers"} with a ZIP code here.</>}
      {left.length > 0 && <span className="sub"> Left out: {left.join("; ")}.</span>}
      <div className="sub" style={{ marginTop: 4 }}>
        A giver’s county is the county of the ZIP code on the gift.{" "}
        {!x ? null : !x.known ? "Which ZIP codes cross a county line is not on file yet, so it cannot be said how much rests on that."
          : x.crossing.length === 0 ? `None of the ${fmtNum(x.zips)} ZIP codes counted here lies partly in another county.`
            : <>{fmtNum(x.crossing.length)} of the {fmtNum(x.zips)} ZIP codes counted here also {x.crossing.length === 1 ? "lies" : "lie"} partly in another county ({x.crossing.slice(0, 6).map((c) => `${c.zip}: ${c.also.join(", ")}`).join("; ")}{x.crossing.length > 6 ? "; and more" : ""}). A gift from one is counted here because most of that ZIP code is here. Those ZIP codes carry {fmtUSD(x.gifts.total)} in {plural(x.gifts.n, "gift")} on file{x.period?.cycle ? ` for ${x.period.label}` : ""}.</>}
      </div>
    </div>
  );
}

// `page` is the Tennessee page on screen; `pinned` keeps the map open (the county page, which is about it)
export function PlaceBar({ page, pinned = false }) {
  const [list, set] = usePlace(), [{ layer, election }, setView] = useMapView();
  const [open, setOpen] = useState(false), [several, setSeveral] = useState(false), [hover, setHover] = useState(""), [votes, setVotes] = useState(null), [saved, setSaved] = useState(0);
  const shown = pinned || open, all = useCountyRows(shown);
  useEffect(() => { if (list.length > 1) setSeveral(true); }, [list.length]);
  // when the state's file for an election is saved in Admin, the vote is read again
  useEffect(() => { const again = () => setSaved((n) => n + 1); window.addEventListener("fec-state-file-saved", again); return () => window.removeEventListener("fec-state-file-saved", again); }, []);
  useEffect(() => {
    if (!shown && !pinned) return undefined;
    let live = true;
    getJSON(`/api/tn/countyvotes/map?election=${election}`).then((x) => { if (live) { setVotes(x); if (!election) setView({ election: x.election }); } }).catch(() => { if (live) setVotes(null); });
    return () => { live = false; };
  }, [shown, pinned, election, saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const L = layerOf(layer), byName = useMemo(() => new Map((all?.counties || []).map((c) => [c.county, c])), [all]), byFips = votes?.counties || {};
  const voteSay = (c) => { const x = byFips[c.fips]; return `${x?.leader ? `${x.leader} (${x.party}) led the ${votes.shade.race} race here with ${pctText(x.share)}` : x && !x.state ? "no results yet" : "results on file"}${x?.local ? "; county and city races on file" : ""}`; };
  const say = (c) => { const row = byName.get(c.name); return `${c.name} County: ${layer === "votes" ? voteSay(c) : row ? L.say(row) : "…"}`; };
  const fill = (c) => { if (layer === "votes") { const x = byFips[c.fips]; return x?.party ? seatFill(x.party) : SEAT_FILL.none; } const row = byName.get(c.name); return STEP[row ? L.bin(row) : 0]; };
  const counts = useMemo(() => { const n = {}; if (layer !== "votes") for (const c of all?.counties || []) { const b = L.bin(c); n[b] = (n[b] || 0) + 1; } return n; }, [all, layer]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (name) => set(clickPlace(list, name, several));
  const why = FOLLOWS[page], narrowed = list.length > 0;

  return (
    <div className="tx-panel" role="region" aria-label="Place" style={{ marginTop: 10, padding: "10px 14px", borderColor: narrowed ? "var(--brass)" : undefined }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span className="sub">Place</span>
        <b>{placeText(list)}</b>
        {list.length > 1 && list.length <= 8 && list.map((n) => <button key={n} className="fec-btn ghost sm" onClick={() => set(list.filter((x) => x !== n))} title={`Take ${n} County out`} aria-label={`Take ${n} County out`}>{n} ✕</button>)}
        {narrowed && <button className="fec-btn ghost sm" onClick={() => { set([]); setSeveral(false); }}>✕ All of Tennessee</button>}
        <select value="" onChange={(e) => { if (e.target.value) set(several ? [...list, e.target.value] : [e.target.value]); }} aria-label={several ? "Add a county" : "Choose a county"} style={sel}>
          <option value="">{several ? "Add a county…" : "Choose a county…"}</option>{COUNTIES.filter((c) => !several || !list.includes(c.name)).map((c) => <option key={c.fips} value={c.name}>{c.name}</option>)}
        </select>
        <label className="fec-check" title="Pick more than one county: each click on the map adds a county or takes it away"><input type="checkbox" checked={several} onChange={(e) => { setSeveral(e.target.checked); if (!e.target.checked && list.length > 1) set([list[0]]); }} /> Several</label>
        {!pinned && <button className="fec-btn ghost sm" style={{ marginLeft: "auto" }} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "Hide the map ▴" : "Show the map ▾"}</button>}
      </div>
      {narrowed && <div className="sub" style={{ marginTop: 6, color: why === true ? undefined : "var(--warn)" }}>{why === true ? `This page shows ${placeText(list)} only.` : `This page still shows all of Tennessee: ${why || "it is not kept by county"}.`}</div>}
      {shown && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <div className="tx-seg" role="group" aria-label="Colour the map by">{LAYERS.map((l) => <button key={l.id} aria-pressed={layer === l.id} onClick={() => setView({ layer: l.id })}>{l.label}</button>)}</div>
            {layer === "votes" && <div className="tx-seg" role="group" aria-label="Election on the map">{(votes?.elections || []).map((e) => <button key={e.id} aria-pressed={election === e.id} onClick={() => setView({ election: e.id })}>{e.name}</button>)}</div>}
          </div>
          <div className="sub" style={{ marginTop: 8 }}>{L.about}{layer === "grants" && all?.grantsFrom ? ` ${all.grantsFrom} to ${all.grantsTo}.` : ""}</div>
          <svg viewBox={`0 0 ${TN.width} ${TN.height}`} role="group" aria-label="Tennessee counties" style={{ width: "100%", height: "auto", display: "block", marginTop: 10 }}>
            {TN.counties.map((c) => {
              const on = list.includes(c.name), x = byFips[c.fips];
              return (
                <path key={c.fips} d={c.d} role="button" tabIndex={0} aria-label={say(c)} aria-pressed={on} fill={fill(c)} fillOpacity={layer === "votes" && x && !x.state ? 0.45 : 1} stroke="var(--ink)" strokeWidth={0.8} style={{ cursor: "pointer", outline: "none" }}
                  onClick={() => pick(c.name)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(c.name); } }} onMouseEnter={() => setHover(c.fips)} onMouseLeave={() => setHover("")} onFocus={() => setHover(c.fips)} onBlur={() => setHover("")}><title>{say(c)}</title></path>
              );
            })}
            {layer === "votes" && TN.counties.filter((c) => byFips[c.fips]?.local).map((c) => <circle key={`l${c.fips}`} cx={c.at[0]} cy={c.at[1]} r={3.2} fill="var(--bone)" stroke="var(--ink)" strokeWidth={1} style={{ pointerEvents: "none" }} />)}
            {TN.counties.filter((c) => list.includes(c.name)).map((c) => <path key={`s${c.fips}`} d={c.d} fill="none" stroke="var(--brass)" strokeWidth={2.5} style={{ pointerEvents: "none" }} />)}
          </svg>
          <div className="sub" style={{ minHeight: 18, marginTop: 4 }}>{hover ? say(TN.counties.find((c) => c.fips === hover)) : several ? "Click counties to add them or take them away." : "Click a county to show it alone; click it again for all of Tennessee."}</div>
          <div className="sub" style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 6 }}>
            {layer !== "votes" ? L.steps.map(([step, label]) => <span key={label}><Swatch fill={STEP[step]} />{label}{all ? ` · ${fmtNum(counts[step] || 0)}` : ""}</span>) : votes?.shade ? <>
              <span>Shaded by who led the {votes.shade.race} race in the county (certified):</span>
              <span><Swatch fill={SEAT_FILL.R} />Republican</span><span><Swatch fill={SEAT_FILL.D} />Democrat</span>
              <span><svg width="10" height="10" style={{ marginRight: 5, verticalAlign: "-1px" }}><circle cx="5" cy="5" r="3.5" fill="var(--bone)" stroke="var(--ink)" /></svg>county and city races on file</span>
            </> : <span>No shading for this election: it had party primaries, not one race every county shared.</span>}
            <span><i style={{ display: "inline-block", width: 14, height: 10, border: "2px solid var(--brass)", borderRadius: 2, marginRight: 5, boxSizing: "border-box" }} />picked</span>
          </div>
          {layer !== "votes" && all && (
            <details style={{ marginTop: 10 }}>
              <summary className="sub" style={{ cursor: "pointer" }}>All 95 counties as a list</summary>
              <div className="fec-table-wrap" style={{ maxHeight: 420, overflowY: "auto", marginTop: 6 }}>
                <table className="fec-table">
                  <thead><tr><th>County</th><th>{L.label}</th></tr></thead>
                  <tbody>{all.counties.map((c) => <tr key={c.county}><td style={{ whiteSpace: "nowrap" }}><Swatch fill={STEP[L.bin(c)]} /><button className="tx-linkbtn" style={list.includes(c.county) ? { fontWeight: 700 } : undefined} onClick={() => pick(c.county)}>{c.county}</button></td><td className="sub">{L.say(c)}</td></tr>)}</tbody>
                </table>
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
