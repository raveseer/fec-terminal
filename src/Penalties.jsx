// Tennessee → State filings → Penalties and late filers: the civil penalties the Registry of Election Finance voted on
// (read from its meeting minutes), the Registry's own lists of who has not filed, the FEC's fines and enforcement
// cases, and a calendar of what is due and who is behind. Gathered by server/penalties.js.
import { useEffect, useState } from "react";
import { go } from "./route.js";
import { fmtUSD, fmtNum, timeAgo, downloadCSV } from "./lib.js";
import { post, qs, inputStyle, num, row, Seg, useGet, Pager, Period, useCycle } from "./parts.jsx";

const KIND = { assessed: "Penalty assessed", reduced: "Penalty reduced", rescinded: "Penalty taken back", upheld: "Penalty left standing", "no action": "No action taken", "show cause": "Show-cause notice issued", referred: "Referred elsewhere", continued: "Put off to a later meeting", discussed: "Discussed", listed: "Listed", unclear: "Not clear from the minutes", "see the related case": "See the related case" };
const dateOf = (d) => (/^\d{4}-\d\d-\d\d$/.test(d || "") ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : d || "");
const days = (d, today) => Math.round((Date.parse(`${d}T12:00:00`) - Date.parse(`${today}T12:00:00`)) / 86_400_000);

function Status({ st, onCheck, said }) {
  if (!st) return null;
  const m = st.minutes;
  return (
    <div className="sub" style={{ marginTop: 10 }}>
      Minutes read: {fmtNum(m.read)} meetings{m.from ? `, ${dateOf(m.from)} to ${dateOf(m.to)}` : ""} ({fmtNum(m.months)} of {fmtNum(m.monthsWanted)} months of the Registry’s calendar looked through){m.failed ? `, ${fmtNum(m.failed)} could not be read` : ""} · FEC cases on file: {fmtNum(st.cases.rows)}, fines: {fmtNum(st.fines.rows)}
      {st.running ? <> · <span className="fec-spin">checking{st.what ? `: ${st.what}` : ""}</span></> : st.lastRunAt ? ` · last checked ${timeAgo(st.lastRunAt)}` : ""}
      {" · "}<button className="tx-linkbtn" disabled={st.running} onClick={onCheck}>Check now</button>
      {said && <span role="status"> · {said}</span>}
      {st.errors?.length > 0 && <div className="tx-note warn">Not answered: {st.errors.join("; ")}</div>}
    </div>
  );
}

function StatePenalties({ seed, tick, onCheck, said }) {
  const [cycle] = useCycle(), [f, setF] = useState({ q: seed?.q || "", kind: "money", year: "", min: "", unsure: false }), [off, setOff] = useState(0), [open, setOpen] = useState(null);
  useEffect(() => { if (seed?.t) { setF((x) => ({ ...x, q: seed.q || "", kind: seed.q ? "" : x.kind })); setOff(0); } }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setOff(0); }, [cycle]);
  const set = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setOff(0); };
  const { d, err } = useGet(`/api/tn/penalties?${qs({ q: f.q.trim(), kind: f.kind, year: f.year, min: f.min, unsure: f.unsure ? "1" : "", cycle, offset: off || "", t: tick || "" })}`);
  const hist = useGet(open ? `/api/tn/penalties/history?${qs(open.cases ? { case: open.cases.split(",")[0].trim() } : { name: open.name })}` : null).d;
  const csv = () => downloadCSV("tn-registry-penalties.csv", ["meeting", "case", "name", "complaint_by", "what_happened", "amount", "each_or_total", "total", "was", "violation_or_heading", "the_minutes_say", "reader_sure", "minutes"], (d?.rows || []).map((r) => [r.meeting, r.cases, r.name, r.by, KIND[r.kind] || r.kind, r.amount, r.basis, r.total, r.was, r.violation || r.section, r.quote, r.sure ? "yes" : "no", r.minutes]));
  return (
    <>
      <div className="tx-panel">
        <div style={row}>
          <input style={{ ...inputStyle, width: 210 }} value={f.q} onChange={(e) => set("q")(e.target.value)} placeholder="Name or case number" aria-label="Name or case number" />
          <select style={inputStyle} value={f.kind} onChange={(e) => set("kind")(e.target.value)} aria-label="What happened"><option value="money">Penalties with a dollar amount</option><option value="">Everything the minutes record</option>{(d?.kinds || []).map((k) => <option key={k.kind} value={k.kind}>{KIND[k.kind] || k.kind} ({fmtNum(k.n)})</option>)}</select>
          <select style={inputStyle} value={f.year} onChange={(e) => set("year")(e.target.value)} aria-label="Year of the meeting"><option value="">{cycle ? `Meetings in ${Number(cycle) - 1} and ${cycle}` : "Every year"}</option>{(d?.years || []).map((y) => <option key={y.y} value={y.y}>{y.y} ({fmtNum(y.n)})</option>)}</select>
          <label className="sub">at least $<input style={{ ...inputStyle, width: 80, marginLeft: 4 }} inputMode="numeric" value={f.min} onChange={(e) => set("min")(e.target.value.replace(/\D/g, ""))} aria-label="Smallest amount" /></label>
          <label className="fec-check"><input type="checkbox" checked={f.unsure} onChange={(e) => set("unsure")(e.target.checked)} /> only where the reader is unsure</label>
          <Period cycle={f.year ? undefined : cycle} note={f.year ? `meetings in ${f.year} shown` : "by the day of the meeting"} />
        </div>
        <Status st={d?.status} onCheck={onCheck} said={said} />
        <div className="tx-note">The Registry publishes no list of penalties, only the minutes of its meetings. Each line here was read from the minutes by pattern, and shows the sentence it rests on with a link to the minutes. A vote can be changed at a later meeting: open a line to see the case’s history.</div>
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && (
        <>
          <div className="tx-kpis">
            <div className="tx-kpi"><span>Penalties assessed</span><b>{fmtUSD(d.totals.assessed)}</b><small>{fmtNum(d.totals.assessedN)} votes, before any later change</small></div>
            <div className="tx-kpi"><span>Reduced</span><b>{fmtNum(d.totals.reducedN)}</b><small>votes to lower a penalty</small></div>
            <div className="tx-kpi"><span>Taken back</span><b>{fmtNum(d.totals.rescindedN)}</b><small>votes to rescind or waive</small></div>
            {d.totals.unsure > 0 && <div className="tx-kpi"><span>Reader unsure</span><b>{fmtNum(d.totals.unsure)}</b><small>check these against the minutes</small></div>}
          </div>
          {open && hist && (
            <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)" }}>
              <div style={{ ...row, justifyContent: "space-between" }}><h3 style={{ margin: 0 }}>{open.name} <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {open.cases ? `case ${open.cases.split(",")[0].trim()}` : "every matter under this name"}, meeting by meeting</span></h3><button className="fec-btn ghost sm" onClick={() => setOpen(null)}>Close</button></div>
              {hist.rows.map((h, i) => <div key={i} style={{ marginTop: 8, fontSize: 13 }}><b style={{ fontWeight: 600 }}>{dateOf(h.meeting)}</b> · {KIND[h.kind] || h.kind}{h.amount != null ? `: ${fmtUSD(h.amount)}${h.basis === "each" ? " each" : h.basis === "total" ? " in all" : ""}` : ""}{h.was != null ? ` (was ${fmtUSD(h.was)})` : ""}{h.cases ? ` · case ${h.cases}` : ""}{!h.sure && <span style={{ color: "var(--warn)" }}> · reader unsure</span>}
                {h.violation && <div className="sub">for {h.violation}</div>}{h.quote && <div className="sub">“{h.quote}”</div>}<a className="fec-extlink" href={h.minutes} target="_blank" rel="noopener noreferrer">The minutes ↗</a></div>)}
            </div>
          )}
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ ...row, justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid var(--line)" }}><span className="sub">{fmtNum(d.total)} line{d.total === 1 ? "" : "s"}</span>{d.rows.length > 0 && <button className="tx-linkbtn" onClick={csv}>Export this page (CSV)</button>}</div>
            <div className="fec-table-wrap">
              <table className="fec-table">
                <thead><tr><th>Meeting</th><th>Case</th><th>Name</th><th>What happened</th><th style={num}>Amount</th><th>The minutes say</th></tr></thead>
                <tbody>
                  {d.rows.map((r) => (
                    <tr key={r.id}>
                      <td style={{ whiteSpace: "nowrap" }}>{dateOf(r.meeting)}</td><td style={{ whiteSpace: "nowrap" }}>{r.cases}</td>
                      <td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600, textAlign: "left" }} onClick={() => setOpen({ name: r.name, cases: r.cases })}>{r.name}</button>{r.by && <div className="sub">complaint by {r.by}</div>}</td>
                      <td>{KIND[r.kind] || r.kind}{!r.sure && <span style={{ color: "var(--warn)" }} title="The reader could not be sure from the wording. Check the minutes."> ?</span>}<div className="sub">{r.violation ? `for ${r.violation}` : r.section}</div></td>
                      <td style={num}>{r.amount == null ? "" : <>{fmtUSD(r.total ?? r.amount)}{r.basis === "each" && r.total !== r.amount ? <div className="sub">{fmtUSD(r.amount)} each</div> : null}{r.was != null ? <div className="sub">was {fmtUSD(r.was)}</div> : null}</>}</td>
                      <td className="sub" style={{ maxWidth: 380 }}>{r.quote ? `“${r.quote.length > 190 ? `${r.quote.slice(0, 190)}…` : r.quote}” ` : ""}<a className="fec-extlink" href={r.minutes} target="_blank" rel="noopener noreferrer">minutes ↗</a></td>
                    </tr>
                  ))}
                  {!d.rows.length && <tr><td colSpan={6} className="sub" style={{ padding: 16 }}>{d.status.minutes.read ? "Nothing fits. Loosen the filters, or choose “All years” at the top." : "No minutes have been read yet. Press Check now; the first pass works back through the Registry’s calendar a few months at a time."}</td></tr>}
                </tbody>
              </table>
            </div>
            <div style={{ padding: "0 16px" }}><Pager offset={d.offset} size={200} total={d.total} onGo={setOff} /></div>
          </div>
        </>
      )}
    </>
  );
}

function NotFiled({ tick }) {
  const [f, setF] = useState({ kind: "", year: "", q: "" });
  const { d, err } = useGet(`/api/tn/penalties/notfiled?${qs({ ...f, q: f.q.trim(), t: tick || "" })}`);
  return (
    <>
      <div className="tx-panel"><div style={row}>
        <Seg label="Who" value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[["", "Candidates and PACs"], ["candidate", "Candidates"], ["pac", "PACs"]]} />
        <select style={inputStyle} value={f.year || d?.year || ""} onChange={(e) => setF({ ...f, year: e.target.value })} aria-label="Year">{(d?.years || []).map((y) => <option key={y.year} value={y.year}>{y.year} ({fmtNum(y.n)})</option>)}{!d?.years?.length && <option value="">{d?.year}</option>}</select>
        <input style={{ ...inputStyle, width: 200 }} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Name" aria-label="Name" />
        {d && <span className="sub">{fmtNum(d.rows.length)} on the list{d.asOf ? ` · as the Registry had it ${timeAgo(d.asOf)}` : ""}</span>}
      </div>
        <div className="tx-note">This is the Registry’s own list of candidates and PACs that have not filed a report that was due, by report. {d && <><a className="fec-extlink" href={d.source.candidate} target="_blank" rel="noopener noreferrer">Candidates ↗</a> <a className="fec-extlink" href={d.source.pac} target="_blank" rel="noopener noreferrer">PACs ↗</a></>} A name leaves the Registry’s list once the report comes in; it stays here marked as no longer listed.</div>
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: 640, overflowY: "auto" }}><table className="fec-table">
        <thead><tr><th>Report not filed</th><th>Name</th><th>Kind</th><th>On the list since</th><th>Now</th></tr></thead>
        <tbody>{d.rows.map((r, i) => <tr key={i}><td>{r.report} {d.year}</td><td style={{ fontWeight: 600 }}>{r.name}</td><td>{r.kind === "pac" ? "PAC" : "Candidate"}</td><td className="sub">{timeAgo(r.since)}</td><td>{r.still ? "still listed" : <span className="sub">no longer listed</span>}</td></tr>)}
          {!d.rows.length && <tr><td colSpan={5} className="sub" style={{ padding: 16 }}>Nothing on file for {d.year} yet.</td></tr>}</tbody></table></div></div>}
    </>
  );
}

function Federal({ tick }) {
  const [f, setF] = useState({ tn: "1", q: "", type: "", min: "" });
  const { d, err } = useGet(`/api/enforcement/federal?${qs({ tn: f.tn, q: f.q.trim(), type: f.type, min: f.min, t: tick || "" })}`);
  return (
    <>
      <div className="tx-panel"><div style={row}>
        <Seg label="Where" value={f.tn} onChange={(v) => setF({ ...f, tn: v })} options={[["1", "Touching Tennessee"], ["0", "Everywhere"]]} />
        <Seg label="Kind" value={f.type} onChange={(v) => setF({ ...f, type: v })} options={[["", "All"], ["af", "Fines for late reports"], ["mur", "Enforcement cases"], ["adr", "Dispute resolution"]]} />
        <input style={{ ...inputStyle, width: 200 }} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Committee, candidate or respondent" aria-label="Name" />
        <label className="sub">at least $<input style={{ ...inputStyle, width: 80, marginLeft: 4 }} inputMode="numeric" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value.replace(/\D/g, "") })} aria-label="Smallest amount" /></label>
        <Period cycle="" note="every year the FEC has on file" />
      </div>
        <div className="tx-note">Fines for late and missing reports come from the FEC’s own file. Enforcement cases and settlements come from the FEC’s legal search; a case counts as touching Tennessee when a respondent is a Tennessee committee or candidate on file here, by its FEC number or its whole name. Many cases name people only, so some that concern Tennessee are not marked.</div>
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && (
        <>
          <div className="tx-kpis">
            <div className="tx-kpi"><span>Fines</span><b>{fmtUSD(d.totals.fineAmount)}</b><small>{fmtNum(d.totals.fines)} fines{d.fines.length >= 500 ? ", newest 500 listed" : ""}</small></div>
            <div className="tx-kpi"><span>Cases</span><b>{fmtNum(d.totals.cases)}</b><small>{fmtUSD(d.totals.casePenalties)} in penalties{d.cases.length >= 500 ? ", newest 500 listed" : ""}</small></div>
          </div>
          {d.fines.length > 0 && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Fines for late and missing reports</h3><div className="fec-table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}><table className="fec-table">
            <thead><tr><th>Committee</th><th>Report</th><th>What</th><th style={num}>Fine</th><th>Paid</th><th></th></tr></thead>
            <tbody>{d.fines.map((x) => <tr key={x.no}><td style={{ fontWeight: 600 }}>{x.name}{x.candidate && <div className="sub">{x.candidate}{x.state ? ` · ${x.state}` : ""}</div>}</td><td>{x.report} {x.year}</td><td>{x.late}</td><td style={num}>{fmtUSD(x.amount)}</td><td>{x.paid}</td><td><a className="fec-extlink" href={x.url} target="_blank" rel="noopener noreferrer">AF {x.no} ↗</a></td></tr>)}</tbody></table></div></div>}
          {d.cases.length > 0 && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Enforcement cases</h3><div className="fec-table-wrap" style={{ maxHeight: 640, overflowY: "auto" }}><table className="fec-table">
            <thead><tr><th>Case</th><th>Respondents</th><th>About</th><th>How it ended</th><th style={num}>Penalty</th><th>Opened, closed</th></tr></thead>
            <tbody>{d.cases.map((c) => <tr key={`${c.type}${c.no}`}><td style={{ whiteSpace: "nowrap" }}><a className="fec-extlink" href={c.url} target="_blank" rel="noopener noreferrer">{c.type === "adr" ? "ADR" : "MUR"} {c.no} ↗</a><div className="sub" style={{ whiteSpace: "normal" }}>{c.name}</div></td>
              <td>{c.respondents.slice(0, 5).join("; ")}{c.respondents.length > 5 ? `; and ${c.respondents.length - 5} more` : ""}{c.why && <div className="sub">Tennessee: {c.why}</div>}</td><td className="sub">{c.subjects.join(", ")}</td><td className="sub">{c.outcomes.join("; ")}</td><td style={num}>{c.penalty ? fmtUSD(c.penalty) : ""}</td><td className="sub">{dateOf(c.opened)}{c.closed ? ` to ${dateOf(c.closed)}` : ", open"}</td></tr>)}</tbody></table></div></div>}
          {!d.fines.length && !d.cases.length && <div className="tx-panel"><div className="sub">{d.status.cases.rows || d.status.fines.rows ? "Nothing fits." : "Nothing has been loaded from the FEC yet. It loads by itself within the hour, or press Check now on the first tab."}</div></div>}
        </>
      )}
    </>
  );
}

function Calendar({ tick }) {
  const { d, err } = useGet(`/api/tn/calendar?t=${tick || ""}`);
  if (err) return <div className="fec-error" role="alert">{err}</div>;
  if (!d) return <div className="fec-empty"><span className="fec-spin">Loading the calendar</span></div>;
  const ahead = d.deadlines.filter((x) => !x.past), behind = d.deadlines.filter((x) => x.past).reverse();
  const list = (rows) => (
    <div className="fec-table-wrap"><table className="fec-table">
      <thead><tr><th>Due</th><th>Report</th><th>Who files it</th><th>It covers</th></tr></thead>
      <tbody>{rows.map((x, i) => { const n = days(x.due, d.today); return <tr key={i}><td style={{ whiteSpace: "nowrap" }}><b style={{ fontWeight: 600 }}>{dateOf(x.due)}</b><div className="sub">{n === 0 ? "today" : n > 0 ? `in ${n} day${n === 1 ? "" : "s"}` : `${-n} day${n === -1 ? "" : "s"} ago`}</div></td><td>{x.report}</td><td>{x.who}</td><td className="sub">{x.from ? `${dateOf(x.from)} to ${dateOf(x.to)}` : ""}</td></tr>; })}
        {!rows.length && <tr><td colSpan={4} className="sub" style={{ padding: 16 }}>Nothing on file. The deadlines load by themselves within the hour.</td></tr>}</tbody></table></div>
  );
  return (
    <>
      <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Coming up <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· the next 200 days</span></h3>{list(ahead)}</div>
      <div className="tx-cols">
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Who is behind, by the Registry’s list <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {d.notFiled.asOf ? `as of ${timeAgo(d.notFiled.asOf)}` : "not loaded yet"}</span></h3>
          <div className="fec-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}><table className="fec-table"><thead><tr><th>Name</th><th>Report not filed</th></tr></thead>
            <tbody>{d.notFiled.rows.map((r, i) => <tr key={i}><td style={{ fontWeight: 600 }}>{r.name} <span className="sub">· {r.kind === "pac" ? "PAC" : "candidate"}</span></td><td>{r.report}</td></tr>)}{!d.notFiled.rows.length && <tr><td colSpan={2} className="sub" style={{ padding: 16 }}>Nobody is listed.</td></tr>}</tbody></table></div></div>
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Accounts you follow <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· a report past its deadline that is not on the account’s list</span></h3>
          <div className="fec-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}><table className="fec-table"><thead><tr><th>Account</th><th>Report</th><th>Was due</th><th>List checked</th></tr></thead>
            <tbody>{d.followed.map((r, i) => <tr key={i}><td style={{ fontWeight: 600 }}>{r.name}</td><td>{r.report}</td><td>{dateOf(r.due)}</td><td className="sub">{timeAgo(r.checked)}</td></tr>)}{!d.followed.length && <tr><td colSpan={4} className="sub" style={{ padding: 16 }}>None of the state accounts you follow is missing a report whose deadline has passed, as far as their lists here show.</td></tr>}</tbody></table></div></div>
      </div>
      <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Just passed <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· the last 120 days</span></h3>{list(behind)}</div>
      <div className="sub" style={{ margin: "8px 2px" }}>State deadlines are the Registry’s published ones; a candidate’s depend on which elections they are in. Federal dates are the FEC’s regular quarterly and monthly reports; reports tied to one state’s primary are not listed.</div>
    </>
  );
}

export default function Penalties({ seed }) {
  const [tab, setTab] = useState("state"), [tick, setTick] = useState(0), [said, setSaid] = useState(null);
  useEffect(() => { if (seed?.t) setTab(seed.tab || "state"); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (t) => { setTab(t); go({ view: "tennessee", sub: "penalties", tab: t === "state" ? "" : t }); };
  const check = async () => { setSaid(null); try { const r = await post("/api/tn/penalties/sync", {}); setSaid(r.running ? "A check is already running." : "Checking the Registry and the FEC; new lines appear as they arrive."); setTimeout(() => setTick((n) => n + 1), 6000); } catch (e) { setSaid(e.message); } };
  return (
    <>
      <p className="tx-lede">Who was <b>penalized</b>, who is <b>late</b>, and <b>what is due next</b>: the Registry of Election Finance’s votes on civil penalties, its lists of those who have not filed, the FEC’s fines and enforcement cases, and the filing calendar.</p>
      <div className="tx-subnav" role="tablist" aria-label="Penalties and late filers" style={{ display: "inline-flex" }}>
        {[["state", "State penalties"], ["notfiled", "Who has not filed"], ["federal", "Federal fines and cases"], ["calendar", "Filing calendar"]].map(([v, l]) => <button key={v} role="tab" aria-selected={tab === v} onClick={() => show(v)}>{l}</button>)}
      </div>
      {tab === "state" && <StatePenalties seed={seed} tick={tick} onCheck={check} said={said} />}
      {tab === "notfiled" && <NotFiled tick={tick} />}
      {tab === "federal" && <Federal tick={tick} />}
      {tab === "calendar" && <Calendar tick={tick} />}
    </>
  );
}
