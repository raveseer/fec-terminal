// Tennessee → Candidates → Congress: how Tennessee's members voted on every roll call, the financial disclosure reports
// filed with the House, and the gifts federal lobbyists report making to Tennessee's members, candidates and committees.
// Gathered by server/congress.js.
import { useEffect, useState } from "react";
import { go } from "./route.js";
import { fmtUSD, fmtUSDshort, fmtNum, timeAgo, downloadCSV } from "./lib.js";
import { post, qs, inputStyle, num, row, Seg, useGet, Pager, Period, useCycle, partyPill } from "./parts.jsx";

const dateOf = (d) => (/^\d{4}-\d\d-\d\d$/.test(d || "") ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : d || "");
const YES = new Set(["Yea", "Aye"]), NO = new Set(["Nay", "No"]);
const voteColor = (v) => (YES.has(v) ? "var(--olive)" : NO.has(v) ? "var(--rose)" : "var(--muted)");

function Status({ st, onCheck, said }) {
  if (!st) return null;
  return (
    <div className="sub" style={{ marginTop: 10 }}>
      Votes on file: {st.votes.length ? st.votes.map((v) => `${v.chamber === "S" ? "Senate" : "House"} ${v.year}: ${fmtNum(v.n)}`).join(" · ") : "none yet"} · disclosure reports: {fmtNum(st.disclosures)} · lobbyists’ gifts kept: {fmtNum(st.ld203.rows)}{st.ld203.notCounted > 0 ? ` (${fmtNum(st.ld203.notCounted)} more are second copies or earlier versions, not counted)` : ""}
      {st.lda && <> · LDA.gov: {fmtNum(st.lda.searched)} of {fmtNum(st.lda.searches)} searches done, {fmtNum(st.lda.gifts)} gifts read{st.lda.waitingUntil ? " (asked to wait; it starts again by itself)" : ""}, no key or account used</>}
      {st.running ? <> · <span className="fec-spin">gathering{st.what ? `: ${st.what}` : ""}</span></> : st.lastRunAt ? ` · last checked ${timeAgo(st.lastRunAt)}` : ""}
      {" · "}<button className="tx-linkbtn" disabled={st.running} onClick={onCheck}>Check now</button>{said && <span role="status"> · {said}</span>}
      {st.errors?.length > 0 && <div className="tx-note warn">Not answered: {st.errors.join("; ")}</div>}
    </div>
  );
}

function Votes({ tick, onCheck, said }) {
  const [cycle] = useCycle(), [f, setF] = useState({ chamber: "", member: "", q: "", split: false, year: "" }), [off, setOff] = useState(0);
  useEffect(() => { setOff(0); }, [cycle]);
  const set = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setOff(0); };
  const { d, err } = useGet(`/api/congress/votes?${qs({ chamber: f.chamber, member: f.member, q: f.q.trim(), split: f.split ? "1" : "", year: f.year, cycle, offset: off || "", t: tick || "" })}`);
  const csv = () => downloadCSV("tn-congress-votes.csv", ["date", "chamber", "number", "bill", "question", "title", "result", "yeas", "nays", "tennessee_votes", "source"], (d?.rows || []).map((v) => [v.date, v.chamber === "S" ? "Senate" : "House", v.number, v.bill, v.question, v.title, v.result, v.yeas, v.nays, v.cast.map((c) => `${c.name}: ${c.vote}`).join(" | "), v.url]));
  return (
    <>
      <div className="tx-panel">
        <div style={row}>
          <Seg label="Chamber" value={f.chamber} onChange={set("chamber")} options={[["", "House and Senate"], ["H", "House"], ["S", "Senate"]]} />
          <select style={inputStyle} value={f.member} onChange={(e) => set("member")(e.target.value)} aria-label="Member"><option value="">Every Tennessee member</option>{(d?.members || []).map((m) => <option key={m.key} value={m.key}>{m.chamber === "S" ? "Sen." : "Rep."} {m.name}{m.district ? ` (TN-${m.district})` : ""}</option>)}</select>
          <input style={{ ...inputStyle, width: 220 }} value={f.q} onChange={(e) => set("q")(e.target.value)} placeholder="Bill number or words in the question" aria-label="Bill or words" />
          <label className="fec-check" title="Votes where Tennessee’s members did not all vote the same way"><input type="checkbox" checked={f.split} onChange={(e) => set("split")(e.target.checked)} /> only where they split</label>
          <select style={inputStyle} value={f.year} onChange={(e) => set("year")(e.target.value)} aria-label="Year"><option value="">{cycle ? `${Number(cycle) - 1} and ${cycle}` : "Every year on file"}</option>{(d?.years || []).map((y) => <option key={y} value={y}>{y}</option>)}</select>
          <Period cycle={f.year ? undefined : cycle} note={f.year ? `votes in ${f.year} shown` : "by the day of the vote"} />
        </div>
        <Status st={d?.status} onCheck={onCheck} said={said} />
        <div className="tx-note">Every recorded vote of the House and the Senate, with how Tennessee’s members voted. The first pass over this Congress takes a few hours; new votes are picked up every half hour.</div>
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && (
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ ...row, justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid var(--line)" }}><span className="sub">{fmtNum(d.total)} vote{d.total === 1 ? "" : "s"}</span>{d.rows.length > 0 && <button className="tx-linkbtn" onClick={csv}>Export this page (CSV)</button>}</div>
          <div className="fec-table-wrap">
            <table className="fec-table">
              <thead><tr><th>Date</th><th>Vote</th><th>What was voted on</th><th>Result</th><th>How Tennessee voted</th></tr></thead>
              <tbody>
                {d.rows.map((v) => (
                  <tr key={`${v.chamber}${v.year}${v.number}`}>
                    <td style={{ whiteSpace: "nowrap" }}>{dateOf(v.date)}</td>
                    <td style={{ whiteSpace: "nowrap" }}><a className="fec-extlink" href={v.url} target="_blank" rel="noopener noreferrer">{v.chamber === "S" ? "Senate" : "House"} {v.number} ↗</a></td>
                    <td><b style={{ fontWeight: 600 }}>{v.bill}</b> {v.question}{v.title && <div className="sub">{v.title.length > 200 ? `${v.title.slice(0, 200)}…` : v.title}</div>}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{v.result}<div className="sub">{v.yeas}–{v.nays}</div></td>
                    <td>{v.cast.length ? <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{v.cast.map((c) => <span key={c.member} className="tx-pill" style={{ borderColor: voteColor(c.vote), color: voteColor(c.vote) }} title={c.vote}>{c.name.split(",")[0]} · {YES.has(c.vote) ? "yes" : NO.has(c.vote) ? "no" : c.vote.toLowerCase()}</span>)}</span> : <span className="sub">no Tennessee member recorded</span>}</td>
                  </tr>
                ))}
                {!d.rows.length && <tr><td colSpan={5} className="sub" style={{ padding: 16 }}>{d.status.votes.length ? "No vote fits. Loosen the filters, or choose “All years” at the top." : "No votes are on file yet. They start arriving within ten minutes of the app starting, or press Check now."}</td></tr>}
              </tbody>
            </table>
          </div>
          <div style={{ padding: "0 16px" }}><Pager offset={d.offset} size={100} total={d.total} onGo={setOff} /></div>
        </div>
      )}
    </>
  );
}

function Disclosures({ tick }) {
  const [cycle] = useCycle(), [f, setF] = useState({ year: "", kind: "", members: false, q: "" });
  const { d, err } = useGet(`/api/congress/disclosures?${qs({ year: f.year, kind: f.kind, members: f.members ? "1" : "", q: f.q.trim(), cycle, t: tick || "" })}`);
  return (
    <>
      <div className="tx-panel">
        <div style={row}>
          <input style={{ ...inputStyle, width: 200 }} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Name or district" aria-label="Name or district" />
          <select style={inputStyle} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} aria-label="Kind of report"><option value="">Every kind of report</option>{(d?.kinds || []).map((k) => <option key={k.kind} value={k.kind}>{k.what} ({fmtNum(k.n)})</option>)}</select>
          <select style={inputStyle} value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })} aria-label="Report year"><option value="">{cycle ? `Report years ${Number(cycle) - 1} and ${cycle}` : "Every report year"}</option>{(d?.years || []).map((y) => <option key={y.year} value={y.year}>{y.year} ({fmtNum(y.n)})</option>)}</select>
          <label className="fec-check"><input type="checkbox" checked={f.members} onChange={(e) => setF({ ...f, members: e.target.checked })} /> sitting members only</label>
          <Period cycle={f.year ? undefined : cycle} note={f.year ? `report year ${f.year} shown` : "by report year"} />
        </div>
        <div className="tx-note">The House Clerk’s list of financial disclosure reports from Tennessee: annual reports, reports of stock and other trades, and candidates’ reports. Each line opens the report itself at the Clerk’s site. The reports are for looking into conflicts of interest; the law forbids using them for a commercial purpose, to set anyone’s credit rating, or to ask anyone for money.</div>
        {d && <div className="tx-note warn" style={{ color: "var(--muted)" }}><b style={{ color: "var(--bone)" }}>Senators’ reports are not gathered.</b> {d.senate.why} <a className="fec-extlink" href={d.senate.url} target="_blank" rel="noopener noreferrer">The Senate’s disclosure search ↗</a></div>}
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: 700, overflowY: "auto" }}><table className="fec-table">
        <thead><tr><th>Filed</th><th>Name</th><th>Seat</th><th>Report</th><th></th></tr></thead>
        <tbody>{d.rows.map((r) => <tr key={`${r.year}${r.doc}`}><td style={{ whiteSpace: "nowrap" }}>{dateOf(r.filed)}</td><td style={{ fontWeight: 600 }}>{r.name}{r.member && <span className="sub"> · member</span>}</td><td>{r.seat}</td><td>{r.what}<div className="sub">report year {r.year}</div></td><td><a className="fec-extlink" href={r.url} target="_blank" rel="noopener noreferrer">The report ↗</a></td></tr>)}
          {!d.rows.length && <tr><td colSpan={5} className="sub" style={{ padding: 16 }}>{d.status.disclosures ? "Nothing fits." : "The list has not been loaded yet. It loads by itself within ten minutes of the app starting."}</td></tr>}</tbody></table></div></div>}
    </>
  );
}

// lobbyists' reported gifts; `to` narrows to one member, candidate or committee (used on the candidate page too)
export function LobbyGiving({ to = "", compact = false, tick = "" }) {
  const [cycle] = useCycle(), [f, setF] = useState({ q: "", year: "", min: "", pick: "" });
  const { d, err } = useGet(`/api/congress/ld203?${qs({ to: to || f.pick, q: f.q.trim(), year: f.year, min: f.min, cycle, t: tick || "" })}`);
  // the export carries where each gift was read and, as its last line, the sentence LDA.gov asks to travel with its data
  const csv = () => downloadCSV("tn-lobbyists-reported-gifts.csv", ["date", "amount", "lobbyist", "firm_or_registrant", "given_by", "committee_paid", "person_named", "counted_for", "why", "report_year", "period", "read_from", "retrieved", "report"], [...(d?.rows || []).map((r) => [r.date, r.amount, r.lobbyist, r.registrant, r.contributor, r.payee, r.honoree, r.toName, r.how, r.year, r.period, r.source, r.retrieved, r.link]), [d?.cite || ""]]);
  if (compact && d && !d.total) return null;
  return (
    <>
      <div className="tx-panel">
        {compact && <h3 style={{ marginTop: 0 }}>Federal lobbyists who reported giving <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· form LD-203, beside the donors above</span></h3>}
        <div style={row}>
          <input style={{ ...inputStyle, width: 220 }} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Lobbyist, firm or committee" aria-label="Lobbyist, firm or committee" />
          {!to && <select style={inputStyle} value={f.pick} onChange={(e) => setF({ ...f, pick: e.target.value })} aria-label="Who it went to"><option value="">Every Tennessee member, candidate and committee</option>{(d?.byRecipient || []).map((r) => <option key={r.id} value={r.id}>{r.name} ({fmtUSDshort(r.total)})</option>)}</select>}
          <select style={inputStyle} value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })} aria-label="Report year"><option value="">{cycle ? `Reports for ${Number(cycle) - 1} and ${cycle}` : "Every report year"}</option>{(d?.years || []).map((y) => <option key={y.year} value={y.year}>{y.year} ({fmtNum(y.n)})</option>)}</select>
          <label className="sub">at least $<input style={{ ...inputStyle, width: 80, marginLeft: 4 }} inputMode="numeric" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value.replace(/\D/g, "") })} aria-label="Smallest amount" /></label>
          <Period cycle={f.year ? undefined : cycle} note={f.year ? `reports for ${f.year} shown` : "by report year"} />
          {d && <span className="sub">{fmtNum(d.total)} gifts · {fmtUSD(d.amount)} · {fmtNum(d.givers)} lobbyists and firms</span>}
          {d?.rows.length > 0 && <button className="tx-linkbtn" onClick={csv}>Export (CSV)</button>}
        </div>
        {d && <div className="tx-note">{d.note}</div>}
        {d && <div className="tx-note" role="note" style={{ marginTop: 6 }}><b style={{ fontWeight: 600 }}>Source note.</b> {d.cite} <a className="fec-extlink" href="https://lda.gov/" target="_blank" rel="noopener noreferrer">LDA.gov ↗</a></div>}
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && d.total > 0 && (
        <>
          {!compact && <div className="tx-cols">
            <div className="tx-panel"><h3>Who gave the most</h3><ol className="tx-rank">{d.byGiver.slice(0, 12).map((g, i) => <li key={i}><span className="nm" style={{ whiteSpace: "normal" }}>{g.name}{g.registrant && g.registrant !== g.name && <span className="sub"> · {g.registrant}</span>}</span><span className="amt">{fmtUSDshort(g.total)}</span><span className="meter"><i style={{ width: `${Math.max(1, (g.total / d.byGiver[0].total) * 100)}%` }} /></span></li>)}</ol></div>
            <div className="tx-panel"><h3>Who it went to</h3><ol className="tx-rank">{d.byRecipient.slice(0, 12).map((g) => <li key={g.id}><span className="nm" style={{ whiteSpace: "normal" }}><button style={{ whiteSpace: "normal" }} onClick={() => setF({ ...f, pick: g.id })}>{g.name}</button></span><span className="amt">{fmtUSDshort(g.total)}</span><span className="meter"><i style={{ width: `${Math.max(1, (g.total / d.byRecipient[0].total) * 100)}%` }} /></span></li>)}</ol></div>
          </div>}
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: compact ? 360 : 700, overflowY: "auto" }}><table className="fec-table">
            <thead><tr><th>Date</th><th>Lobbyist or firm</th><th>Paid to</th><th>For</th><th style={num}>Amount</th></tr></thead>
            <tbody>{d.rows.map((r) => <tr key={r.id}><td style={{ whiteSpace: "nowrap" }}>{dateOf(r.date)}</td><td><b style={{ fontWeight: 600 }}>{r.lobbyist || r.registrant}</b>{r.lobbyist && <div className="sub">{r.registrant}</div>}{r.contributor && !/^self$/i.test(r.contributor) && <div className="sub">given by {r.contributor}</div>}</td><td>{r.payee}{r.honoree && <div className="sub">naming {r.honoree}</div>}</td><td>{r.toName}<div className="sub">{r.how}</div><div className="sub">{r.link ? <a className="fec-extlink" href={r.link} target="_blank" rel="noopener noreferrer" title={`Retrieved from LDA.gov ${r.retrieved}`}>the report on LDA.gov ↗</a> : `read from the ${r.source}’s file`}{r.amended ? " · amended report" : ""}</div></td><td style={num}>{fmtUSD(r.amount)}</td></tr>)}</tbody></table></div>
            {d.total > d.rows.length && <div className="sub" style={{ padding: "8px 16px" }}>The newest {fmtNum(d.rows.length)} of {fmtNum(d.total)} are listed. The totals cover them all.</div>}</div>
        </>
      )}
      {d && !d.total && !compact && <div className="tx-panel"><div className="sub">{d.status.ld203.files ? "No reported gift fits." : "The lobbyists’ reports have not been read yet. One half-year’s file is read each half hour, newest first."}</div></div>}
    </>
  );
}

export default function Congress({ seed }) {
  const [tab, setTab] = useState("votes"), [tick, setTick] = useState(0), [said, setSaid] = useState(null);
  useEffect(() => { if (seed?.t) setTab(seed.tab || "votes"); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (t) => { setTab(t); go({ view: "tennessee", sub: "congress", tab: t === "votes" ? "" : t }); };
  const check = async () => { setSaid(null); try { const r = await post("/api/congress/sync", {}); setSaid(r.running ? "A check is already running." : "Asking the House and the Senate; new lines appear as they arrive."); setTimeout(() => setTick((n) => n + 1), 6000); } catch (e) { setSaid(e.message); } };
  const tn = useGet(`/api/congress/tn?t=${tick}`).d;
  return (
    <>
      <p className="tx-lede">Tennessee in <b>Congress</b>: how its members voted, the financial disclosure reports filed with the House, and the gifts federal lobbyists report making to its members, candidates and committees.</p>
      {tn?.members?.length > 0 && <div className="tx-panel"><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{tn.members.map((m) => <span key={m.bioguide} className="tx-pill" style={{ borderColor: "var(--line)" }}>{partyPill(m.party)} {m.chamber === "S" ? "Sen." : "Rep."} {m.name}{m.district ? ` · TN-${m.district}` : ""}</span>)}</div></div>}
      <div className="tx-subnav" role="tablist" aria-label="Congress" style={{ display: "inline-flex" }}>
        {[["votes", "Votes"], ["disclosures", "Financial disclosures"], ["lobbyists", "Lobbyists’ gifts"]].map(([v, l]) => <button key={v} role="tab" aria-selected={tab === v} onClick={() => show(v)}>{l}</button>)}
      </div>
      {tab === "votes" && <Votes tick={tick} onCheck={check} said={said} />}
      {tab === "disclosures" && <Disclosures tick={tick} />}
      {tab === "lobbyists" && <LobbyGiving tick={tick} />}
    </>
  );
}
