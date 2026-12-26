// Election results beside the money.
//   RaceResult    one federal race: each candidate's share of the votes next to their share of the money
//   SenateMap     the states, to pick a Senate race by clicking one
//   CountyResults one Tennessee county's ballot: every race, with the whole race beside it (shown under the county map)
// Everything shown is read from the app's own store (server/results.js): a click asks nothing of the web.
import { useEffect, useMemo, useState } from "react";
import { fmtUSD, fmtNum, timeAgo, getJSON } from "./lib.js";
import US from "./maps/us-states.json";

const PARTY_NAME = { R: "Republican", D: "Democrat", I: "Independent", L: "Libertarian", G: "Green", O: "Other" };
export const SEAT_FILL = { R: "#8E2B2B", D: "#24468F", other: "#2F6B46", none: "var(--panel3)" };
export const seatFill = (p) => (p === "R" || p === "D" ? SEAT_FILL[p] : p ? SEAT_FILL.other : SEAT_FILL.none);
export const pctText = (v) => (v == null ? "—" : `${v >= 10 ? v.toFixed(1) : v.toFixed(2)}%`);
export const dayText = (iso) => { const m = String(iso || "").match(/^(\d{4})-(\d\d)-(\d\d)/); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : ""; };
const Party = ({ p }) => (p ? <span className={`tx-pill ${p === "D" ? "dem" : p === "R" ? "rep" : ""}`} title={PARTY_NAME[p] || p}>{p}</span> : null);
// certified or unofficial, said the same way on every race
export const Standing = ({ r }) => <span className="tx-pill" style={r.certified ? { borderColor: "var(--olive)", color: "var(--olive)" } : { borderColor: "var(--warn)", color: "var(--warn)" }} title={r.detail}>{r.label}</span>;
const Possible = ({ why }) => <span className="tx-pill" style={{ marginLeft: 6, borderColor: "var(--warn)", color: "var(--warn)" }} title={why || "Matched on part of the name only"}>possible match</span>;
const Won = ({ certified, word = "Won" }) => <span className="tx-pill win" style={{ marginLeft: 6, fontWeight: 700 }} title={certified ? "The winner, by the certified count" : "The winner as called; the count was not certified when it was read"}>✓ {word}{certified ? "" : " (unofficial)"}</span>;
// a bar for a share of 100, thin, with the figure beside it in the page's own ink
const Share = ({ v, kind }) => (
  <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 150, justifyContent: "flex-end" }}>
    <span aria-hidden="true" style={{ flex: "1 1 70px", height: 8, minWidth: 60, background: "var(--panel3)", borderRadius: 4, overflow: "hidden" }}>
      <i style={{ display: "block", height: "100%", width: `${Math.max(0, Math.min(100, v || 0))}%`, background: kind === "money" ? "var(--brass)" : "var(--olive)", borderRadius: 4 }} />
    </span>
    <span style={{ fontFamily: "var(--font-num)", minWidth: 52, textAlign: "right" }}>{pctText(v)}</span>
  </span>
);
const Credit = ({ list }) => (list?.length ? <> · results from {list.map((c, i) => <span key={c.name}>{i ? ", with the count from " : ""}<a className="fec-extlink" href={c.url} target="_blank" rel="noopener noreferrer">{c.name} ↗</a></span>)} (CC BY 4.0)</> : null);
const num = { textAlign: "right", fontFamily: "var(--font-num)", whiteSpace: "nowrap" };

// =============================================================================================
//  One federal race
// =============================================================================================
export function RaceResult({ office, state, district, cycle, onOpen }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null);
  const want = office === "S" || (office === "H" && district);
  useEffect(() => {
    if (!want) { setD(null); return undefined; }
    let live = true; setD(null); setErr(null);
    getJSON(`/api/results/race?${new URLSearchParams({ office, state, district: office === "H" ? district : "", cycle: String(cycle) })}`).then((x) => { if (live) setD(x); }).catch((e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [office, state, district, cycle, want]);
  if (!want) return null;
  if (err) return <div className="tx-panel"><h3>Election result</h3><div className="tx-note warn">{err}</div></div>;
  if (!d) return <div className="tx-panel"><h3>Election result</h3><span className="fec-spin">Reading the stored result</span></div>;
  if (d.none) return <div className="tx-panel"><h3>Election result</h3><div className="sub">{d.none}</div></div>;
  const m = d.money, ballot = d.rows.filter((r) => r.onBallot), off = d.rows.filter((r) => !r.onBallot);
  const row = (r) => (
    <tr key={`${r.name}|${r.fec?.id || ""}`} style={r.writeIn ? { color: "var(--muted)" } : undefined}>
      <td>
        {r.fec && onOpen ? <button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => onOpen(r)} title="Open this candidate’s page">{r.name}</button> : <b style={{ fontWeight: r.writeIn ? 400 : 600 }}>{r.name}</b>}
        {" "}<Party p={r.writeIn ? "" : r.party} />{r.won && <Won certified={d.certified} />}{r.fec?.incumbent && <span className="sub"> · incumbent</span>}
        {!r.onBallot && <span className="tx-pill" style={{ marginLeft: 6 }} title="Reported money to the FEC for this seat, but was not on the November ballot: lost a primary, withdrew, or never qualified">not on the November ballot</span>}
        {r.fec?.match === "possible" && <Possible why={r.fec.why} />}
        {r.fec && r.fec.match === "possible" && <div className="sub">possibly {r.fec.name} ({r.fec.id}){r.fec.why ? `: ${r.fec.why}` : ""}</div>}
      </td>
      <td style={num}>{r.votes == null ? "—" : fmtNum(r.votes)}</td>
      <td style={{ textAlign: "right" }}>{r.onBallot ? <Share v={r.voteShare} kind="votes" /> : <span className="sub">no votes: not on the ballot</span>}</td>
      <td style={num}>{r.raised == null ? (r.writeIn ? "" : <span className="sub" title="No campaign under this name reported money to the FEC for this seat in this period">no money on file</span>) : fmtUSD(r.raised)}{r.raised != null && r.through && r.through !== m.through ? <div className="sub">through {dayText(r.through)}</div> : null}</td>
      <td style={{ textAlign: "right" }}>{r.moneyShare == null ? <span className="sub">{r.raised == null ? "" : "not counted in this seat"}</span> : <Share v={r.moneyShare} kind="money" />}</td>
    </tr>
  );
  return (
    <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "14px 18px 4px" }}>
        <h3 className="tx-h" style={{ marginBottom: 4 }}>Election result <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {d.electionName}</span> <Standing r={d} /></h3>
        <div className="sub">
          {d.title} · {d.totalVotes ? `${fmtNum(d.totalVotes)} votes` : "no votes reported"} · {d.detail}.
          {" "}Source: {d.source.url ? <a className="fec-extlink" href={d.source.url} target="_blank" rel="noopener noreferrer">{d.source.name} ↗</a> : d.source.name}
          {d.source.updated ? `, count updated ${dayText(d.source.updated)}` : ""}{d.source.readAt ? `, read ${timeAgo(d.source.readAt)}` : ""}<Credit list={d.source.credit} />.
        </div>
        {d.notes.map((n) => <div key={n} className="tx-note warn" style={{ marginTop: 6 }}>{n}</div>)}
        {d.differs && <div className="tx-note" style={{ marginTop: 6 }}>Call the Map’s unofficial copy of this race (its count came from {d.differs.source}) differs from the state’s: it has {fmtNum(d.differs.theirs)} votes for {d.differs.name}, {fmtNum(d.differs.by)} {d.differs.by === 1 ? "vote" : "votes"} off. The state’s official count is the one shown.</div>}
      </div>
      <div className="fec-table-wrap">
        <table className="fec-table" style={{ marginTop: 6 }}>
          <thead><tr><th>Candidate</th><th style={{ textAlign: "right" }}>Votes</th><th style={{ textAlign: "right" }}>Share of the votes</th><th style={{ textAlign: "right" }}>Raised, {m.period}</th><th style={{ textAlign: "right" }}>Share of all money raised for the seat</th></tr></thead>
          <tbody>
            {ballot.map(row)}
            {off.length > 0 && <tr><td colSpan={5} className="sub" style={{ paddingTop: 12 }}>Raised money for this seat but were not on the November ballot ({off.length}):</td></tr>}
            {off.map(row)}
          </tbody>
        </table>
      </div>
      <div className="tx-note" style={{ padding: "0 18px 14px" }}>
        <span style={{ display: "inline-flex", gap: 14, flexWrap: "wrap", alignItems: "center", marginBottom: 4 }}>
          <span><i style={{ display: "inline-block", width: 14, height: 8, borderRadius: 4, background: "var(--olive)", marginRight: 5 }} />share of the votes</span>
          <span><i style={{ display: "inline-block", width: 14, height: 8, borderRadius: 4, background: "var(--brass)", marginRight: 5 }} />share of the money</span>
        </span><br />
        {m.onFile ? <>Money is what each campaign reported to the FEC as total receipts for the two years {m.period}{m.through ? `, in reports through ${dayText(m.through)}` : ""}: {fmtUSD(m.total)} in all from {m.candidates} candidate{m.candidates === 1 ? "" : "s"} who registered for this seat, on the ballot or not. A share is of that total.</> : <>No money figures yet: the FEC’s file of this cycle’s campaigns has not been read.</>}
        {m.senate && <> These are <b>two-year</b> figures. The list below shows the FEC’s totals for the whole <b>six-year</b> term, so a senator’s figure there is larger.</>}
        {" "}Source: <a className="fec-extlink" href={m.url} target="_blank" rel="noopener noreferrer">{m.source} ↗</a>. People are matched by office, district, party and name; a match the app is not sure of says “possible”.
      </div>
    </div>
  );
}

// =============================================================================================
//  The states: pick a Senate race by clicking one
// =============================================================================================
export function SenateMap({ cycle, state, onSelect }) {
  const [w, setW] = useState(null); const [hover, setHover] = useState("");
  useEffect(() => { let live = true; setW(null); getJSON(`/api/results/winners?office=S&cycle=${cycle}`).then((d) => { if (live) setW(d); }).catch(() => { if (live) setW({ seats: {}, none: true }); }); return () => { live = false; }; }, [cycle]);
  const seats = w?.seats || {}, names = Object.fromEntries(US.states.map((s) => [s.id, s.name]));
  const say = (id) => { const s = seats[id]; return !s ? `${names[id]}: no Senate race on file for ${cycle}` : s.open ? `${names[id]}: not decided` : `${names[id]}: ${s.name} (${s.party}) won${s.share != null ? ` with ${pctText(s.share)}` : ""} · ${s.label.toLowerCase()}`; };
  return (
    <div className="tx-panel" style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "flex-start" }}>
      <div style={{ flex: "1 1 420px", maxWidth: 640, minWidth: 260 }}>
        <div className="sub" style={{ marginBottom: 6 }}>U.S. Senate, {cycle} · click a state for its race</div>
        <svg viewBox={`0 0 ${US.width} ${US.height}`} role="group" aria-label={`States with a Senate race in ${cycle}`} style={{ width: "100%", height: "auto", display: "block" }}>
          {US.states.map((s) => {
            const seat = seats[s.id], on = s.id === state;
            return (
              <path key={s.id} d={s.d} role="button" tabIndex={0} aria-label={say(s.id)} aria-pressed={on}
                fill={seat ? (seat.open ? "var(--muted)" : seatFill(seat.party)) : SEAT_FILL.none} stroke={on ? "var(--brass)" : "var(--ink)"} strokeWidth={on ? 3.5 : 1.2} style={{ cursor: "pointer", outline: "none" }}
                onClick={() => onSelect(s.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s.id); } }}
                onMouseEnter={() => setHover(s.id)} onMouseLeave={() => setHover("")} onFocus={() => setHover(s.id)} onBlur={() => setHover("")}><title>{say(s.id)}</title></path>
            );
          })}
          {/* the chosen state again on top, so its outline is not hidden by its neighbours */}
          {US.states.filter((s) => s.id === state).map((s) => <path key="sel" d={s.d} fill="none" stroke="var(--brass)" strokeWidth={3.5} style={{ pointerEvents: "none" }} />)}
        </svg>
      </div>
      <div style={{ minWidth: 200, flex: "0 1 260px", fontSize: 13 }}>
        <div style={{ minHeight: 40 }}>{hover ? say(hover) : state ? say(state) : ""}</div>
        <div style={{ display: "grid", gap: 4, marginTop: 8 }} className="sub">
          {[["Republican won", SEAT_FILL.R], ["Democrat won", SEAT_FILL.D], ["Someone else won", SEAT_FILL.other], ["Not decided", "var(--muted)"], [`No Senate race in ${cycle}`, SEAT_FILL.none]].map(([l, c]) => <span key={l}><i style={{ display: "inline-block", width: 14, height: 10, background: c, border: "1px solid var(--line)", borderRadius: 2, marginRight: 6 }} />{l}</span>)}
          <span><i style={{ display: "inline-block", width: 14, height: 10, border: "2px solid var(--brass)", borderRadius: 2, marginRight: 6 }} />the state shown below</span>
        </div>
        {w?.none && <div className="tx-note">No results are kept for {cycle}; the map only picks the state.</div>}
      </div>
    </div>
  );
}

// =============================================================================================
//  Tennessee, county by county
// =============================================================================================
const GROUP_TITLE = { federal: "U.S. Senate and House", state: "State offices", measure: "Constitutional amendments", courts: "Courts", county: "County offices", city: "City and town offices" };
const MONEY_SRC = { fec: "FEC", tn: "state Registry", local: "county reports" };

function MoneyCell({ r, onPerson, onLocal }) {
  const m = r.money;
  if (!m) return r.writeIn || r.lump ? null : <span className="sub">none on file here</span>;
  const figure = m.raised != null ? fmtUSD(m.raised) : m.listed > 0 ? `${fmtUSD(m.listed)} listed by name` : m.building ? "being added up" : "account on file, no totals read";
  const open = m.src === "local" ? () => onLocal?.(m.id) : () => onPerson?.(r.name);
  return (
    <>
      <button className="tx-linkbtn" style={{ fontFamily: "var(--font-num)" }} onClick={open} title="Open this campaign’s donors">{figure}</button>{m.match === "possible" && <Possible why={m.why} />}
      <div className="sub">{MONEY_SRC[m.src]}{m.last ? `, through ${dayText(m.last)}` : ""}{m.match === "possible" && m.why ? ` · ${m.why}` : ""}</div>
    </>
  );
}

function CountyRace({ r, county, period, onPerson, onLocal }) {
  const both = !r.wholeCounty && r.raceTotal != null, nameWon = r.kind && /primary/i.test(r.kind) ? "Nominated" : /Retention/i.test(r.kind || "") ? "Kept" : "Won";
  const anyMoney = r.rows.some((x) => x.money), money = r.group !== "measure" && !/Retention/i.test(r.kind || "");
  return (
    <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "12px 16px 2px" }}>
        <h3 className="tx-h" style={{ marginBottom: 4, fontSize: 16 }}>{r.title}{r.kind ? <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}> · {r.kind}</span> : null} <Standing r={r} /></h3>
        <div className="sub">
          {fmtNum(r.countyTotal)} votes in {county} County{both ? ` · ${fmtNum(r.raceTotal)} in the whole race, across ${r.raceCounties} counties` : r.wholeCounty && r.raceCounties === 1 && r.group !== "city" ? " · this county is the whole race" : ""} · {r.detail}.
          {" "}Source: {r.source.url ? <a className="fec-extlink" href={r.source.url} target="_blank" rel="noopener noreferrer">{r.source.name} ↗</a> : r.source.name}{r.source.printed ? `, printed ${r.source.printed}` : ""}{r.source.uploaded ? `, from the state’s file uploaded ${new Date(r.source.uploaded).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : ""}<Credit list={r.source.credit} />.
        </div>
        {r.notes.map((n) => <div key={n} className="tx-note" style={{ marginTop: 5 }}>{n}</div>)}
      </div>
      <div className="fec-table-wrap">
        <table className="fec-table" style={{ marginTop: 6 }}>
          <thead>
            <tr><th rowSpan={2} style={{ verticalAlign: "bottom" }}>{r.group === "measure" || /Retention/i.test(r.kind || "") ? "Choice" : "Person"}</th><th colSpan={2} style={{ textAlign: "right", borderBottom: "1px solid var(--line-soft)" }}>In {county} County</th>
              {both && <th colSpan={2} style={{ textAlign: "right", borderBottom: "1px solid var(--line-soft)" }}>Whole race</th>}
              {money && <th rowSpan={2} style={{ textAlign: "right", verticalAlign: "bottom" }} title="What the whole campaign reported. It is not money raised in this county.">Whole campaign raised, {period}<div className="sub" style={{ fontWeight: 400 }}>not a county figure</div></th>}</tr>
            <tr><th style={{ textAlign: "right" }}>Votes</th><th style={{ textAlign: "right" }}>Share here</th>{both && <><th style={{ textAlign: "right" }}>Votes</th><th style={{ textAlign: "right" }}>Share of the race</th></>}</tr>
          </thead>
          <tbody>
            {r.rows.length === 0 && <tr><td colSpan={6} className="sub">No candidate qualified.</td></tr>}
            {r.rows.map((x, i) => (
              <tr key={`${x.name}|${i}`} style={x.writeIn || x.lump ? { color: "var(--muted)" } : undefined}>
                <td><b style={{ fontWeight: x.writeIn || x.lump ? 400 : 600 }}>{x.name}</b> <Party p={x.party} />{x.won && <Won certified={r.certified} word={nameWon} />}</td>
                <td style={num}>{fmtNum(x.votes)}</td><td style={{ textAlign: "right" }}><Share v={x.share} kind="votes" /></td>
                {both && <><td style={num}>{x.raceVotes == null ? "—" : fmtNum(x.raceVotes)}</td><td style={num}>{pctText(x.raceShare)}</td></>}
                {money && <td style={{ textAlign: "right" }}><MoneyCell r={x} onPerson={onPerson} onLocal={onLocal} /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {money && !anyMoney && r.rows.length > 0 && <div className="tx-note" style={{ padding: "0 16px 12px" }}>No campaign account on file here matches a name in this race.</div>}
    </div>
  );
}

// One county's results for one election: every race on its ballot, the county's votes beside the whole race.
// The county map (CountyMap.jsx) picks the county and the election; this reads and shows the races.
export function CountyResults({ county, election, saved = 0, onPerson, onLocal }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [st, setSt] = useState(null);
  useEffect(() => { getJSON("/api/results/status").then(setSt).catch(() => setSt(null)); }, []);
  useEffect(() => {
    if (!county || !election) { setD(null); return undefined; }
    let live = true; setD(null); setErr(null);
    getJSON(`/api/tn/countyvotes?${new URLSearchParams({ county, election })}`).then((x) => { if (live) setD(x); }).catch((e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [county, election, saved]);
  const groups = useMemo(() => { const g = new Map(); for (const r of d?.races || []) (g.get(r.group) || g.set(r.group, []).get(r.group)).push(r); return [...g]; }, [d]);
  return (
    <>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {county && !d && !err && <div className="fec-empty"><span className="fec-spin">Reading {county} County’s results</span></div>}
      {d && (
        <>
          <div className="tx-panel">
            <h3>{d.county} County <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {d.electionName} · {d.races.length} race{d.races.length === 1 ? "" : "s"} on file</span></h3>
            {d.gaps.map((g) => <div key={g} className="tx-note warn" style={{ marginTop: 4 }}>{g}</div>)}
            <div className="tx-note">“Share here” is a person’s share of the votes cast in {d.county} County. “Share of the race” is their share of the whole district or state. The money column is what the whole campaign reported for {d.period}, wherever it was raised.</div>
          </div>
          {groups.map(([g, races]) => (
            <section key={g} aria-label={GROUP_TITLE[g]}>
              <h3 className="tx-h" style={{ margin: "20px 0 0" }}>{GROUP_TITLE[g]} <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {races.length}</span></h3>
              {races.map((r) => <CountyRace key={r.id} r={r} county={d.county} period={d.period} onPerson={onPerson} onLocal={onLocal} />)}
            </section>
          ))}
        </>
      )}
      <div className="tx-note">
        Sources for the results: the Tennessee Secretary of State’s <a className="fec-extlink" href="https://sos.tn.gov/elections/results" target="_blank" rel="noopener noreferrer">results by precinct ↗</a>, added up by county, for state and federal races; each county election commission’s own report for county and city races, where one has been read; and, for Governor until the state publishes it, <a className="fec-extlink" href="https://www.callthemap.com/results" target="_blank" rel="noopener noreferrer">Call the Map ↗</a> (CC BY 4.0), whose Tennessee count comes from <a className="fec-extlink" href="https://civicapi.org" target="_blank" rel="noopener noreferrer">civicAPI ↗</a>.
        {st ? <> Stored results were last read {timeAgo(st.lastRunAt) || "never"}; they are read again each day until every race is certified{st.races ? ` (${fmtNum(st.certified)} of ${fmtNum(st.races)} races in Call the Map’s file are)` : ""}.</> : null}
      </div>
    </>
  );
}
