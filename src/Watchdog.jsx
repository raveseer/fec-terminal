// Local watchdog: the Comptroller's audits and investigations for a county, beside the county's officials
// and donors on file here. Links go to the Comptroller's own reports. A name that appears in a report is
// shown as "possible", with the sentence it is in; nothing is scored (server/watchdog.js).
import { useEffect, useRef, useState } from "react";
import { fmtUSD, fmtNum, timeAgo } from "./lib.js";
import { post, inputStyle, row, num, plural, useGet } from "./parts.jsx";
import { go } from "./route.js";
import { usePlace } from "./PlaceBar.jsx";

const day = (s) => (s ? new Date(`${s}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");
const findings = (n) => (n === 0 ? "no findings" : plural(n, "finding"));

function County({ county, onClose, onOpenLocal, onInterests }) {
  const { d, err } = useGet(`/api/tn/watchdog/county?county=${encodeURIComponent(county)}`), ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [county]);
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)", scrollMarginTop: 80 }} ref={ref}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}><h3 style={{ margin: 0 }}>{county} County</h3><button className="fec-btn ghost sm" onClick={onClose}>Close</button></div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin">Reading what is on file</span>}
      {d && <>
        <div className="tx-cols" style={{ gridTemplateColumns: "minmax(0, 1.25fr) minmax(0, 1fr)" }}>
          <div>
            <h4 style={{ margin: "0 0 4px" }}>The Comptroller’s reports</h4>
            <div style={{ fontSize: 13, fontWeight: 600, marginTop: 8 }}>Yearly audit</div>
            {!d.audits.filter((a) => !a.error).length && <div className="sub">No audit summary has been read for this county yet.</div>}
            {d.audits.filter((a) => !a.error).map((a) => (
              <div key={a.year} style={{ padding: "6px 0", borderBottom: "1px solid var(--line-soft)", fontSize: 13 }}>
                Year ended June 30, {a.year}: <b>{findings(a.findings)}</b>{a.opinion ? `, opinion ${a.opinion}` : ""} · <a className="fec-extlink" href={a.url} target="_blank" rel="noopener noreferrer">the Comptroller’s summary ↗</a>
                {a.offices.map((o, i) => <div key={i} className="sub" style={{ marginTop: 3 }}><span style={{ color: "var(--bone)" }}>{o.office || "Finding"}</span><ul style={{ paddingLeft: 18, margin: "2px 0 0" }}>{o.items.map((x, j) => <li key={j}>{x}</li>)}</ul></div>)}
              </div>))}
            <div className="sub" style={{ marginTop: 6 }}><a className="fec-extlink" href={d.auditLink} target="_blank" rel="noopener noreferrer">Every audit of {county} County on the Comptroller’s site ↗</a> (the full reports; the app reads only the two-page summaries)</div>
            <div style={{ fontSize: 13, fontWeight: 600, marginTop: 14 }}>Investigations <span className="sub" style={{ fontWeight: 400 }}>· {fmtNum(d.investigations.length)} since 2018</span></div>
            {!d.investigations.length && <div className="sub">None is listed for this county.</div>}
            {d.investigations.map((r) => (
              <div key={r.url} style={{ padding: "6px 0", borderBottom: "1px solid var(--line-soft)", fontSize: 13 }}>
                <span className="sub" style={{ display: "inline-block", minWidth: 96 }}>{day(r.date)}</span><a className="fec-extlink" href={r.url} target="_blank" rel="noopener noreferrer">{r.title} ↗</a>
                {r.exhibit && <> · <a className="fec-extlink" href={r.exhibit} target="_blank" rel="noopener noreferrer">exhibit ↗</a></>}
                <div className="sub">{r.kind}{r.how === "text" ? " · placed in this county by what the report says, not by its title" : ""}{r.error ? ` · could not be read: ${r.error}` : !r.read ? " · not read yet" : ""}</div>
              </div>))}
          </div>
          <div>
            <h4 style={{ margin: "0 0 4px" }}>On file here for the county</h4>
            <div style={{ fontSize: 13, fontWeight: 600, marginTop: 8 }}>Officials <span className="sub" style={{ fontWeight: 400 }}>· {fmtNum(d.officials.n)} with a statement of interests</span></div>
            {d.officials.n > 0 ? <div className="sub">{d.officials.positions.slice(0, 8).map((p) => `${p.position} ${p.n}`).join(" · ")} · <button className="tx-linkbtn" onClick={() => onInterests?.(county)}>open their statements</button></div> : <div className="sub">No statement of interests is on file yet.</div>}
            <div style={{ fontSize: 13, fontWeight: 600, marginTop: 12 }}>Campaign accounts <span className="sub" style={{ fontWeight: 400 }}>· {fmtNum(d.accountCount)}</span></div>
            {!d.accountCount && <div className="sub">No county campaign account is on file here. The county may have no online reports yet.</div>}
            <div style={{ maxHeight: 220, overflowY: "auto" }}>{d.accounts.map((a) => <div key={a.filerId} style={{ fontSize: 13, padding: "2px 0" }}><button className="tx-linkbtn" onClick={() => onOpenLocal?.(a.filerId)}>{a.name}</button>{a.office ? <span className="sub"> · {a.office}</span> : null}</div>)}</div>
            <div style={{ fontSize: 13, fontWeight: 600, marginTop: 12 }}>Largest donors to those accounts <span className="sub" style={{ fontWeight: 400 }}>· {fmtNum(d.donorCount)} people in all</span></div>
            {!d.donors.length && <div className="sub">None on file.</div>}
            {d.donors.map((x, i) => <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "2px 0" }}><span>{x.name}</span><span style={num}>{fmtUSD(x.total)}</span></div>)}
          </div>
        </div>
        <h4 style={{ margin: "18px 0 4px" }}>Possible name matches <span className="sub" style={{ fontWeight: 400 }}>· {fmtNum(d.possible.length)}</span></h4>
        <div className="tx-note">A name on file here that also appears in one of this county’s investigation reports. <b>Only the name matches.</b> It may be a different person, and a person named in a report may be a witness or the one who reported the problem. Read the sentence and the report before drawing anything from it. Nothing is scored.</div>
        {!d.possible.length ? <div className="fec-empty">{d.investigations.some((r) => r.read) ? `No official, candidate or donor on file for this county is named in the ${d.investigations.filter((r) => r.read).length} of its ${d.investigations.length} reports read so far.` : "No report for this county has been read yet."}</div> : (
          <div className="fec-table-wrap"><table className="fec-table">
            <thead><tr><th>Name on file</th><th>On file as</th><th>Report</th><th>The sentence the name is in</th></tr></thead>
            <tbody>{d.possible.map((p, i) => (
              <tr key={i}>
                <td style={{ whiteSpace: "nowrap" }}>{p.filerId ? <button className="tx-linkbtn" onClick={() => onOpenLocal?.(p.filerId)}>{p.name}</button> : p.name}<div><span className="tx-pill" style={{ borderColor: "var(--warn)", color: "var(--warn)" }}>possible</span></div></td>
                <td className="sub">{p.as}</td>
                <td><a className="fec-extlink" href={p.report.url} target="_blank" rel="noopener noreferrer">{p.report.title} ↗</a><div className="sub">{day(p.report.date)}</div></td>
                <td style={{ maxWidth: 460 }}>“{p.quote}”</td>
              </tr>))}</tbody>
          </table></div>)}
      </>}
    </div>
  );
}

export default function Watchdog({ seed, active, onOpenLocal, onInterests }) {
  const { d, err, reload } = useGet("/api/tn/watchdog"), [pick, setPick] = useState(seed?.county || ""), [q, setQ] = useState(""), [only, setOnly] = useState(false), [said, setSaid] = useState(null), st = d?.status;
  // The counties picked on the Tennessee map: one opens here; several narrow the list. (An address that names
  // a county picks it on the map first, so it arrives here the same way.)
  const [place] = usePlace(), placeKey = place.join("|");
  useEffect(() => { setPick(place.length === 1 ? place[0] : ""); }, [placeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) go({ view: "tennessee", sub: "watchdog", ...(pick ? { county: pick } : {}) }); }, [pick, active]);
  useEffect(() => { if (!st?.running) return undefined; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [st?.running, reload]);
  const look = async () => { setSaid(null); try { await post("/api/tn/watchdog/sync", {}); setSaid("Looking now: a few reports at a time."); reload(); } catch (e) { setSaid(e.message); } };
  const pause = async (on) => { try { await post("/api/tn/watchdog/auto", { on }); reload(); } catch (e) { setSaid(e.message); } };
  const rows = (d?.counties || []).filter((c) => (!place.length || place.includes(c.county)) && (!q || c.county.toLowerCase().includes(q.trim().toLowerCase())) && (!only || c.investigations > 0 || c.audit?.findings > 0));
  return (
    <>
      <p className="tx-lede"><b>Audits and investigations.</b> What the Tennessee Comptroller has published about each county, beside the county’s officials and donors on file here. Every line links to the Comptroller’s own report.</p>
      <div className="tx-panel">
        {st && <div className="sub">
          {fmtNum(st.investigations.listed)} investigation reports are listed{st.investigations.first ? ` (${st.investigations.first.slice(0, 4)} to ${st.investigations.newest.slice(0, 4)})` : ""}; the text of {fmtNum(st.investigations.read)} has been read{st.investigations.listed > st.investigations.read + st.investigations.failed ? `, ${fmtNum(st.investigations.listed - st.investigations.read - st.investigations.failed)} still to read` : ""}{st.investigations.failed ? `, ${fmtNum(st.investigations.failed)} could not be read` : ""}.
          {" "}{fmtNum(st.audits.summaries)} county audit summaries are read{st.audits.year ? `; ${fmtNum(st.audits.ready)} counties have their ${st.audits.year} audit out so far` : ""}.
          {" "}{st.running ? `Reading ${st.what} now.` : st.lastAt ? `Last looked ${timeAgo(st.lastAt)}.` : "Not looked yet."} {st.on ? "A few are read every half hour." : "Paused."}
          {st.errors.length > 0 && <div style={{ color: "var(--warn)" }}>{st.errors[st.errors.length - 1]}</div>}
        </div>}
        <div style={{ ...row, marginTop: 8 }}>
          <button className="fec-btn ghost sm" disabled={st?.running} onClick={look}>↺ Look now</button>
          {st && <button className="fec-btn ghost sm" onClick={() => pause(!st.on)}>{st.on ? "Pause" : "Resume"}</button>}
          {st && <span className="sub">Sources: <a className="fec-extlink" href={st.source.investigations} target="_blank" rel="noopener noreferrer">the Comptroller’s investigations ↗</a> · <a className="fec-extlink" href={st.source.audits} target="_blank" rel="noopener noreferrer">county audit reports ↗</a></span>}
          {said && <span className="sub" role="status">{said}</span>}
        </div>
        {err && <div className="fec-error" role="alert">{err}</div>}
      </div>
      {pick && <County county={pick} onClose={() => setPick("")} onOpenLocal={onOpenLocal} onInterests={onInterests} />}
      <div className="tx-panel">
        <div style={row}>
          <h3 style={{ margin: 0 }}>Counties</h3>
          <input style={{ ...inputStyle, width: 200 }} placeholder="County" value={q} onChange={(e) => setQ(e.target.value)} aria-label="County name" />
          <label className="fec-check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Only counties with an investigation or an audit finding</label>
        </div>
        {!d && !err && <span className="fec-spin">Loading</span>}
        {d && <div className="fec-table-wrap" style={{ marginTop: 8 }}><table className="fec-table">
          <thead><tr><th>County</th><th style={{ textAlign: "right" }}>Investigations</th><th>Newest</th><th>Latest audit read</th><th style={{ textAlign: "right" }}>Officials on file</th><th style={{ textAlign: "right" }}>Campaign accounts</th></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.county}>
              <td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => setPick(c.county)}>{c.county}</button></td>
              <td style={num}>{c.investigations ? fmtNum(c.investigations) : "—"}{c.investigations > c.read ? <div className="sub">{fmtNum(c.investigations - c.read)} not read yet</div> : null}</td>
              <td>{c.newest ? day(c.newest) : "—"}</td>
              <td>{c.audit ? `${c.audit.year}: ${findings(c.audit.findings)}` : <span className="sub">not read yet</span>}</td>
              <td style={num}>{c.officials ? fmtNum(c.officials) : "—"}</td><td style={num}>{c.accounts ? fmtNum(c.accounts) : "—"}</td>
            </tr>))}</tbody>
        </table></div>}
        {d && !rows.length && <div className="fec-empty">No county fits.</div>}
      </div>
      {d?.elsewhere.length > 0 && (
        <div className="tx-panel">
          <h3 style={{ margin: 0 }}>Reports that name no county <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {fmtNum(d.elsewhere.length)}</span></h3>
          <div className="sub" style={{ marginTop: 4 }}>State agencies, colleges and groups whose report does not say which county they are in.</div>
          <div style={{ maxHeight: 300, overflowY: "auto", marginTop: 6 }}>{d.elsewhere.map((r) => <div key={r.url} style={{ fontSize: 13, padding: "3px 0" }}><span className="sub" style={{ display: "inline-block", minWidth: 96 }}>{day(r.date)}</span><a className="fec-extlink" href={r.url} target="_blank" rel="noopener noreferrer">{r.title} ↗</a> <span className="sub">· {r.kind}</span></div>)}</div>
        </div>)}
    </>
  );
}
