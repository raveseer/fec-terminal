// The county page: what the app holds about the county picked on the Tennessee map (PlaceBar.jsx), in short
// sections that each open the page with the rest, and then the county's 2026 election results
// (CountyResults, in Results.jsx). With several counties picked it lists them side by side and opens one.
// The figures come from the app's own store (server/countyfile.js, server/results.js).
import { useEffect, useState } from "react";
import { fmtUSD, fmtNum, getJSON } from "./lib.js";
import { go } from "./route.js";
import { useCycle, plural } from "./parts.jsx";
import { CountyResults } from "./Results.jsx";
import { usePlace, useMapView, useCountyRows, fipsOf, layerOf, LAYERS, STEP, Swatch, when } from "./PlaceBar.jsx";

const Open = ({ onClick, children }) => <button className="tx-linkbtn" onClick={onClick} style={{ fontWeight: 600 }}>{children} ▸</button>;
const Card = ({ title, sub, children, foot }) => (
  <div className="tx-panel" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
    <h3 style={{ marginBottom: 0 }}>{title}{sub ? <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}> · {sub}</span> : null}</h3>
    {children}
    {foot ? <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: "auto", paddingTop: 4 }}>{foot}</div> : null}
  </div>
);
const Rows = ({ children }) => <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>{children}</ul>;
const Line = ({ left, right }) => <li style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline" }}><span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{left}</span>{right != null && <span style={{ fontFamily: "var(--font-num)", whiteSpace: "nowrap" }}>{right}</span>}</li>;

// ---- what is on file about the county picked ----
function CountyFile({ f, gifts, onOpen, onLocal }) {
  const c = f.campaigns, p = f.period, per = p.cycle ? p.label : "every year on file", name = `${f.county} County`;
  const req = c.request, asked = req?.status ? `${req.status}${req[`${req.status}At`] ? ` ${when(req[`${req.status}At`])}` : ""}` : req?.decision === "generate" ? "you chose to write; not sent yet" : req?.decision === "ignore" ? "left out by you" : "not decided";
  return (
    <div className="tx-cols">
      <Card title="Campaign money" sub="county and city races"
        foot={<>{c.accounts > 0 && <Open onClick={() => onOpen("local")}>County and city campaigns</Open>}{c.late.n > 0 && <Open onClick={() => onOpen("late")}>Late money</Open>}{req?.need === "request" && <Open onClick={() => onOpen("records")}>Records requests</Open>}</>}>
        {c.reports > 0 ? (
          <div>
            <b>{plural(c.reports, "report")}</b> from {plural(c.accounts, "campaign account")}{c.online?.newest ? `, newest ${when(c.online.newest)}` : ""}.{" "}
            {c.level === 3 ? <>Read from the county’s <a className="fec-extlink" href={c.online.url} target="_blank" rel="noopener noreferrer">{c.online.site ? "own site" : "filing site"} ↗</a>.</> : c.how === "uploaded" ? "These are reports you uploaded." : "Nothing recent is posted, so newer reports are not on file."}
            {c.paper > 0 && <div className="sub">{fmtNum(c.paper)} came as scanned paper; the text of {fmtNum(c.paperRead)} has been read.</div>}
          </div>
        ) : <div><b>No campaign reports on file</b> for {name}{c.how === "empty" ? "; its filing site lists none" : ""}.</div>}
        {c.building && <div className="sub">The totals are being added up again after a restart; they are back within a couple of minutes.</div>}
        {c.top && c.top.length > 0 && (
          <div>
            <div className="sub" style={{ marginBottom: 4 }}>Most gifts listed by name, {per}:</div>
            <Rows>{c.top.map((a) => <Line key={a.id} left={<><button className="tx-linkbtn" onClick={() => onLocal?.(a.id)}>{a.name}</button>{a.office ? <span className="sub"> · {a.office}</span> : null}</>} right={fmtUSD(a.listed)} />)}</Rows>
          </div>
        )}
        {c.top && c.top.length === 0 && c.reports > 0 && <div className="sub">No gifts listed by name for {per}.</div>}
        {c.reports > 0 && <div className="sub">{c.late.n > 0 ? `${plural(c.late.n, "late report")} filed in ${per}${c.late.newest ? `, newest ${when(c.late.newest)}` : ""}.` : `No late reports filed in ${per}.`}{c.held > 0 ? ` ${plural(c.held, "entry", "entries")} wait for your review.` : ""}</div>}
        {req?.need === "request" && <div className="sub">Records request: {asked}.</div>}
      </Card>

      <Card title="Giving from here" sub="to state and federal campaigns" foot={<Open onClick={() => onOpen("place")}>By place</Open>}>
        {!gifts ? <span className="fec-spin">Adding up</span> : gifts.error ? <div className="sub">{gifts.error}</div> : gifts.totals?.count > 0 ? (
          <>
            <div><b>{fmtUSD(gifts.totals.total)}</b> in {plural(gifts.totals.count, "gift")} from {plural(gifts.totals.donors, "donor")} with a ZIP code in {name}, {gifts.period?.cycle ? gifts.period.label : "every year on file"}.</div>
            <div className="sub">{(gifts.bySource || []).map((s) => `${s.source === "tn" ? "State campaigns" : "Federal campaigns"} ${fmtUSD(s.total)}`).join(" · ")}</div>
            <div>
              <div className="sub" style={{ marginBottom: 4 }}>Where the most went:</div>
              <Rows>{(gifts.recipients || []).slice(0, 4).map((r) => <Line key={`${r.source}|${r.recipientId}`} left={<>{r.name}<span className="sub"> · {r.source === "tn" ? "state" : "federal"}</span></>} right={fmtUSD(r.total)} />)}</Rows>
            </div>
            <div className="sub">Counted by the giver’s ZIP code. Gifts stored without one are left out.</div>
          </>
        ) : <div>No stored gift has a ZIP code in {name} for {gifts.period?.cycle ? gifts.period.label : "any year on file"}.</div>}
      </Card>

      <Card title="Officials’ interests" foot={<Open onClick={() => onOpen("interests")}>Officials’ interests</Open>}>
        {f.interests.statements > 0 ? (
          <>
            <div><b>{plural(f.interests.statements, "statement")}</b> from {plural(f.interests.officials, "official")}{p.cycle ? ` for report years ${Number(p.cycle) - 1} and ${p.cycle}` : ""}; {fmtNum(f.interests.read)} read so far.</div>
            {f.interests.positions.length > 0 && <Rows>{f.interests.positions.map((x) => <Line key={x.position} left={x.position} right={fmtNum(x.n)} />)}</Rows>}
            {p.cycle && f.interests.everyYear > f.interests.statements ? <div className="sub">{fmtNum(f.interests.everyYear)} on file across every year.</div> : null}
          </>
        ) : <div>No statement on file for {per}{f.interests.everyYear ? `; ${fmtNum(f.interests.everyYear)} from other years` : ""}.</div>}
      </Card>

      <Card title="Audits and investigations" foot={<Open onClick={() => onOpen("watchdog")}>Audits and investigations</Open>}>
        {f.audit ? <div><b>{f.audit.year} audit: {f.audit.findings ? plural(f.audit.findings, "finding") : "no findings"}</b>{f.audit.url ? <> · <a className="fec-extlink" href={f.audit.url} target="_blank" rel="noopener noreferrer">the Comptroller’s summary ↗</a></> : null}</div> : <div><b>No audit summary on file.</b></div>}
        {f.auditMissing && <div className="sub">The {f.auditMissing.year} summary could not be read: {f.auditMissing.why}.</div>}
        {f.investigations.n > 0 ? (
          <div>
            <div className="sub" style={{ marginBottom: 4 }}>{plural(f.investigations.n, "investigation report")} from the Comptroller name{f.investigations.n === 1 ? "s" : ""} this county. Newest:</div>
            <Rows>{f.investigations.newest.map((x) => <li key={x.url}><a className="fec-extlink" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }} href={x.url} target="_blank" rel="noopener noreferrer">{x.title} ↗</a><span className="sub"> · {when(x.date)}</span></li>)}</Rows>
          </div>
        ) : <div className="sub">No investigation report names this county.</div>}
      </Card>

      <Card title="Public money" foot={<><Open onClick={() => onOpen("state")}>State grants and contracts</Open><Open onClick={() => onOpen("dollars")}>Federal money</Open></>}>
        {f.grants.n > 0 ? (
          <>
            <div><b>{plural(f.grants.n, "state grant")}</b> to projects in {name}{f.grants.from ? `, ${f.grants.from === f.grants.to ? f.grants.from : `${f.grants.from} to ${f.grants.to}`}` : ""}: {fmtUSD(f.grants.total)} in all, with {fmtNum(f.grants.jobs)} new jobs pledged.</div>
            <Rows>{f.grants.top.map((x) => <Line key={`${x.company}|${x.year}`} left={<>{x.company}<span className="sub"> · {x.year}</span></>} right={fmtUSD(x.total)} />)}</Rows>
            <div className="sub">The state’s FastTrack grants only. Tax credits are not public.</div>
          </>
        ) : <div>No grant to a project in {name} is on the state’s FastTrack list.</div>}
        <div className="sub">Federal contracts, grants and loans for work in the county are on the Federal money page.</div>
      </Card>
    </div>
  );
}

// `active`: this page is the one on screen (pages stay mounted, and only the one on screen writes the address)
export function CountyMap({ seed, active, onPerson, onLocal, onOpen }) {
  const [cycle] = useCycle(), [list, setPlace] = usePlace(), [{ layer, election }, setView] = useMapView(), all = useCountyRows(list.length > 1);
  const [focus, setFocus] = useState(""); // with several counties picked: the one whose file is open
  const [f, setF] = useState(null); const [gifts, setGifts] = useState(null); const [err, setErr] = useState(null); const [elections, setElections] = useState([]);
  const [saved, setSaved] = useState(0);
  const county = list.length === 1 ? list[0] : list.includes(focus) ? focus : list[0] || "", fips = fipsOf(county);
  // An address names a county, an election and what the map shows. An older link named only a county and an
  // election, and meant the results.
  useEffect(() => { if (!seed?.t) return; if (seed.county) setPlace([seed.county]); setView({ layer: layerOf(seed.show).id === seed.show ? seed.show : seed.election ? "votes" : "reports", ...(seed.election ? { election: seed.election } : {}) }); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const again = () => setSaved((n) => n + 1); window.addEventListener("fec-state-file-saved", again); return () => window.removeEventListener("fec-state-file-saved", again); }, []);
  useEffect(() => { let live = true; getJSON("/api/tn/countyvotes/map?election=").then((x) => { if (live) { setElections(x.elections || []); if (!election) setView({ election: x.election }); } }).catch(() => {}); return () => { live = false; }; }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!county) { setF(null); return undefined; }
    let live = true; setF(null); setErr(null);
    getJSON(`/api/tn/county/file?${new URLSearchParams({ county, cycle: cycle || "" })}`).then((x) => { if (live) setF(x); }).catch((e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [county, cycle]);
  useEffect(() => {
    if (!fips) { setGifts(null); return undefined; }
    let live = true; setGifts(null);
    getJSON(`/api/tn/place?${new URLSearchParams({ county: fips, cycle: cycle || "" })}`).then((x) => { if (live) setGifts(x); }).catch((e) => { if (live) setGifts({ error: `The gifts from here could not be added up: ${e.message}` }); });
    return () => { live = false; };
  }, [fips, cycle]);
  // the address of this page, while it is the one on screen: one county by name, the election if it is not the newest, what the map shows
  const first = elections[0]?.id || "";
  useEffect(() => {
    if (!active) return;
    const other = election && first && election !== first ? election : "";
    go({ view: "tennessee", sub: "countyvotes", county: list.length === 1 ? list[0] : "", election: other, show: layer !== "reports" || other ? layer : "" }, { replace: true });
  }, [active, list, layer, election, first]);
  // a section's link: its page, narrowed to this county
  const open = (page) => { setPlace([county]); onOpen?.(page); };
  const rows = list.length > 1 ? (all?.counties || []).filter((c) => list.includes(c.county)) : [], cols = LAYERS.filter((l) => l.bin);

  return (
    <>
      <p className="tx-lede">Pick a county on the map to see <b>what is on file about it</b>: its campaign reports, who gives from there, its officials’ interests, audits and investigations, public money, and how it voted in 2026. The same counties stay picked on every Tennessee page that is kept by county.</p>
      {!list.length && <div className="tx-panel"><b>No county is picked.</b> <span className="sub">Click one on the map above, or choose it from the list beside “Place”. To compare a few, tick “Several” first.</span></div>}
      {list.length > 1 && (
        <div className="tx-panel">
          <h3>{plural(list.length, "county", "counties")} picked <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· open one to see everything on file about it</span></h3>
          <div className="fec-table-wrap">
            <table className="fec-table">
              <thead><tr><th>County</th>{cols.map((l) => <th key={l.id}>{l.label}</th>)}</tr></thead>
              <tbody>
                {!all && <tr><td colSpan={cols.length + 1} className="sub">Reading the counties…</td></tr>}
                {rows.map((c) => <tr key={c.county} style={c.county === county ? { background: "var(--panel2)" } : undefined}>
                  <td style={{ whiteSpace: "nowrap" }}><button className="tx-linkbtn" style={{ fontWeight: c.county === county ? 700 : 500 }} aria-pressed={c.county === county} onClick={() => setFocus(c.county)}>{c.county}</button>{c.county === county && <span className="sub"> · shown below</span>}</td>
                  {cols.map((l) => <td key={l.id} className="sub"><Swatch fill={STEP[l.bin(c)]} />{l.say(c)}</td>)}
                </tr>)}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {err && <div className="fec-error" role="alert">{err}</div>}
      {county && (
        <>
          <h2 className="tx-h" style={{ margin: "22px 0 0", fontSize: 22 }}>{county} County <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400, fontSize: 13 }}>· what is on file</span></h2>
          {!f && !err && <div className="fec-empty"><span className="fec-spin">Reading what is on file about {county} County</span></div>}
          {f && <CountyFile f={f} gifts={gifts} onOpen={open} onLocal={onLocal} />}
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", margin: "24px 0 0" }}>
            <h2 className="tx-h" style={{ margin: 0, fontSize: 22 }}>2026 election results</h2>
            <div className="tx-seg" role="group" aria-label="Election">{elections.map((e) => <button key={e.id} aria-pressed={election === e.id} onClick={() => setView({ election: e.id })}>{e.name}</button>)}</div>
          </div>
          <CountyResults county={county} election={election} saved={saved} onPerson={onPerson} onLocal={onLocal} />
        </>
      )}
    </>
  );
}
