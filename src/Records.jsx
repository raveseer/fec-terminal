// Tennessee → Local → Records requests: one line for each of the 95 counties, to keep track of asking its election
// commission for the campaign finance reports it holds on paper. The page writes the letter; it sends nothing.
// What is chosen here, and the name the letter is signed with, are kept in the app's own database (server/records.js).
import { useEffect, useRef, useState } from "react";
import { fmtNum, timeAgo, downloadCSV, getJSON } from "./lib.js";
import { post, inputStyle, row, Seg } from "./parts.jsx";
import { usePlace } from "./PlaceBar.jsx";

const STATUS = [["", "Not sent"], ["sent", "Sent"], ["answered", "Answered"], ["received", "Reports received"]];
const dateOf = (d) => (/^\d{4}-\d\d-\d\d$/.test(d || "") ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
// how far a contact's address was checked: the mark a loaded list gave it, else confirmed or not
const CALL = { N: "call first", D: "call first" };
function Checked({ contact, onRight }) {
  if (!contact.email) return null;
  if (contact.confirmed) return <span title={contact.checked ? `From ${contact.source}: ${contact.checked}` : `From ${contact.source}`}> · confirmed{contact.check === "Y" ? ", seen on the county’s page" : ""}</span>;
  const why = contact.checked || "From the state’s public list. Check it before you rely on it.";
  return <> · <span style={{ color: "var(--warn)" }} title={contact.checked ? `From ${contact.source}: ${why}` : why}>{CALL[contact.check] ? `not confirmed: ${CALL[contact.check]}` : contact.check === "U" ? "not confirmed: county page not checked" : "not confirmed"}</span>{onRight && <> <button className="tx-linkbtn" onClick={onRight}>it is right</button></>}</>;
}
const copy = async (text, done) => { try { await navigator.clipboard.writeText(text); done("Copied."); } catch { done("Copying was not allowed here. Select the text and copy it by hand."); } };

function Letter({ county, onClose, onSent, tick }) {
  const [d, setD] = useState(null), [err, setErr] = useState(null), [said, setSaid] = useState(null);
  useEffect(() => { let live = true; setD(null); setErr(null); setSaid(null); getJSON(`/api/tn/records/letter?county=${encodeURIComponent(county)}`).then((x) => live && setD(x)).catch((e) => live && setErr(e.message)); return () => { live = false; }; }, [county, tick]);
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)" }}>
      <div style={{ ...row, justifyContent: "space-between" }}><h3 style={{ margin: 0 }}>The request to {county} County <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· to read, copy or open in your mail program. Nothing is sent from here.</span></h3><button className="fec-btn ghost sm" onClick={onClose}>Close</button></div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin">Writing the letter</span>}
      {d && (
        <>
          {d.missing.length > 0 && <div className="tx-note warn">Still needed before this can go out: {d.missing.join(" and ")}.</div>}
          <div style={{ marginTop: 10, fontSize: 13 }}><span className="sub">To:</span> <b style={{ fontWeight: 600 }}>{d.to || "no email address on file"}</b>{d.contact.name && <span className="sub"> · {d.contact.name}{d.contact.title ? `, ${d.contact.title}` : ""}</span>}{d.to && !d.contact.confirmed && <span className="tx-pill" style={{ marginLeft: 8, borderColor: "var(--warn)", color: "var(--warn)" }} title={d.contact.checked || "From the state’s public list. Check it before you rely on it."}>{CALL[d.contact.check] ? `not confirmed: ${CALL[d.contact.check]}` : "not confirmed"}</span>}</div>
          {(d.contact.checked || d.contact.note) && <div className="sub" style={{ marginTop: 4 }}>{[d.contact.checked && `This address: ${d.contact.checked}.`, d.contact.note && `Note on the contact: ${d.contact.note}.`, d.contact.phone && CALL[d.contact.check] && `Phone ${d.contact.phone}.`].filter(Boolean).join(" ")}</div>}
          <div style={{ marginTop: 4, fontSize: 13 }}><span className="sub">Subject:</span> <b style={{ fontWeight: 600 }}>{d.subject}</b></div>
          <textarea readOnly value={d.body} aria-label="The letter" style={{ ...inputStyle, width: "100%", minHeight: 300, marginTop: 10, fontSize: 14, lineHeight: 1.5, fontFamily: "var(--font-ui)", whiteSpace: "pre-wrap" }} onFocus={(e) => e.target.select()} />
          <div style={{ ...row, marginTop: 10 }}>
            <button className="fec-btn" onClick={() => copy(d.body, setSaid)}>Copy the letter</button>
            <button className="fec-btn ghost" onClick={() => copy(d.subject, setSaid)}>Copy the subject</button>
            {d.to && <button className="fec-btn ghost" onClick={() => copy(d.to, setSaid)}>Copy the address</button>}
            <a className="fec-btn ghost" href={d.mailto} title="Opens a new message in your own mail program with the address, subject and letter filled in. You press send there.">Open in my mail program</a>
            <button className="fec-btn ghost" onClick={() => onSent(county)} title="Records today as the day you sent it">I sent it: mark as sent today</button>
            {said && <span className="sub" role="status">{said}</span>}
          </div>
        </>
      )}
    </div>
  );
}

export default function Records({ onUpload }) {
  const [d, setD] = useState(null), [err, setErr] = useState(null), [show, setShow] = useState("ask"), [q, setQ] = useState(""), [open, setOpen] = useState(""), [name, setName] = useState(""), [edit, setEdit] = useState(null), [said, setSaid] = useState(null), [tick, setTick] = useState(0);
  const fileRef = useRef(null);
  const load = () => getJSON("/api/tn/records").then((x) => { setD(x); setName((n) => n || x.myName); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [place] = usePlace(); // the counties picked on the Tennessee map: only they are listed, whatever their request stands at
  const save = async (county, change) => { try { const r = await post("/api/tn/records/county", { county, ...change }); setD((x) => (x ? { ...x, counties: x.counties.map((c) => (c.county === county ? r.county : c)) } : x)); setTick((n) => n + 1); load(); return true; } catch (e) { setSaid(e.message); return false; } };
  const saveName = async () => { try { await post("/api/tn/records/me", { name }); setSaid("Your name is saved on this machine."); setTick((n) => n + 1); load(); } catch (e) { setSaid(e.message); } };
  const refresh = async () => { setSaid("Asking the Secretary of State’s list…"); try { const r = await post("/api/tn/records/contacts/refresh", {}); setSaid(`${fmtNum(r.counties)} counties read from the state’s list${r.kept ? `; ${fmtNum(r.kept)} of your own contacts were left as they are` : ""}.`); load(); } catch (e) { setSaid(e.message); } };
  const importSheet = async (e) => { const file = e.target.files?.[0]; if (!file) return; setSaid("Reading the spreadsheet…"); try { const res = await fetch(`/api/tn/records/contacts/import${/\.xlsx$/i.test(file.name) ? "" : "?source=your%20list"}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file }); const r = await res.json(); if (!res.ok) throw new Error(r?.error?.message || "The spreadsheet could not be read."); setSaid(`Contacts for ${fmtNum(r.counties)} counties were taken from your ${r.marks ? "list" : "spreadsheet"}.`); load(); } catch (x) { setSaid(x.message); } finally { if (fileRef.current) fileRef.current.value = ""; } };
  if (err) return <div className="fec-error" role="alert">{err}</div>;
  if (!d) return <div className="fec-empty"><span className="fec-spin">Loading the counties</span></div>;
  const n = d.counts, words = q.trim().toUpperCase();
  const rows = d.counties.filter((c) => (place.length ? place.includes(c.county) : show === "all" || (show === "ask" && c.need === "request" && c.decision !== "ignore") || (show === "undecided" && c.need === "request" && !c.decision) || (show === "tosend" && c.decision === "generate" && !c.status) || (show === "out" && (c.status === "sent" || c.status === "answered")) || (show === "received" && c.status === "received") || (show === "ignored" && c.decision === "ignore") || (show === "portal" && c.need === "portal")) && (!words || `${c.county} ${c.contact.name} ${c.contact.email}`.toUpperCase().includes(words)));
  const csv = () => downloadCSV("tn-county-records-requests.csv", ["county", "needs_a_request", "choice", "status", "sent", "answered", "received", "contact", "email", "email_confirmed", "email_check", "contact_from", "contact_note", "phone", "notes", "reports_uploaded"], d.counties.map((c) => [c.county, c.need === "portal" ? "no: the app gets its reports online" : "yes", c.decision || "undecided", c.status || "not sent", c.sentAt, c.answeredAt, c.receivedAt, c.contact.name, c.contact.email, c.contact.confirmed ? "yes" : "no", c.contact.checked, c.contact.source, c.contact.note, c.contact.phone, c.notes, c.uploaded]));
  return (
    <>
      <p className="tx-lede">Most county election commissions keep campaign finance reports on paper. This page keeps track of <b>asking each one for its reports</b>: you choose which counties to write to, the page fills in the letter, and you send it yourself.</p>
      <div className="tx-note" role="note" title="A reminder you asked for. This page writes the standard letter; Claude Duet can help with anything a county needs beyond it.">Reminder: Claude Duet can help draft county records requests.</div>
      {open && <Letter county={open} tick={tick} onClose={() => setOpen("")} onSent={(c) => save(c, { status: "sent" }).then((ok) => ok && setSaid(`${c} County is marked as sent today.`))} />}
      <div className="tx-panel">
        <div style={row}>
          <label className="sub">Your name, as the letter is signed <input style={{ ...inputStyle, width: 220, marginLeft: 6 }} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && saveName()} placeholder="First and last name" aria-label="Your name for the letter" /></label>
          <button className="fec-btn ghost sm" onClick={saveName} disabled={name.trim() === d.myName}>Save</button>
          <span className="sub">Kept in this app’s database on this machine, with your choices below. The app has no way to send mail.</span>
        </div>
        <div className="sub" style={{ marginTop: 10 }}>
          Who to write to: {d.sheetAt ? `${d.sheetFrom || "your spreadsheet"} (loaded ${timeAgo(d.sheetAt)}), and for the rest ` : ""}the Secretary of State’s public <a className="fec-extlink" href={d.source} target="_blank" rel="noopener noreferrer">list of county election commissions ↗</a>{d.contactsAt ? `, read ${timeAgo(d.contactsAt)}` : ""}. An address is <b>confirmed</b> when it was seen on the county’s own page or you said it is right; the rest are marked <b>not confirmed</b>, with a word on why.
          {" · "}<button className="tx-linkbtn" onClick={refresh}>Read the state’s list again</button>
          {" · "}<label className="tx-linkbtn" style={{ cursor: "pointer" }}>Load my own spreadsheet or list of contacts<input ref={fileRef} type="file" accept=".xlsx,.txt" onChange={importSheet} style={{ display: "none" }} /></label>
        </div>
        {(said || d.note) && <div className="tx-note" role="status">{said || d.note}</div>}
      </div>
      <div className="tx-kpis">
        <div className="tx-kpi"><span>Counties</span><b>{n.all}</b><small>{n.portal} already come in from a portal or a county site that is in use</small></div>
        <div className="tx-kpi"><span>Undecided</span><b>{n.undecided}</b><small>write to them, or ignore them</small></div>
        <div className="tx-kpi"><span>Letter ready, not sent</span><b>{n.toSend}</b></div>
        <div className="tx-kpi"><span>Sent, waiting</span><b>{n.sent}</b><small>{n.answered} answered</small></div>
        <div className="tx-kpi"><span>Reports received</span><b>{n.received}</b><small>{n.ignored} counties ignored</small></div>
      </div>
      <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ ...row, padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
          <Seg label="Which counties" value={show} onChange={setShow} options={[["ask", `To work through (${n.all - n.portal - n.ignored})`], ["undecided", `Undecided (${n.undecided})`], ["tosend", `Ready (${n.toSend})`], ["out", `Sent (${n.sent + n.answered})`], ["received", `Received (${n.received})`], ["ignored", `Ignored (${n.ignored})`], ["portal", `Not needed (${n.portal})`], ["all", `All ${n.all}`]]} />
          <input style={{ ...inputStyle, width: 170 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="County or contact" aria-label="County or contact" />
          <button className="tx-linkbtn" onClick={csv}>Export all 95 (CSV)</button>
        </div>
        <div className="fec-table-wrap">
          <table className="fec-table">
            <thead><tr><th>County</th><th>Who to write to</th><th>Your choice</th><th>Where it stands</th><th>Note</th><th>Reports that came back</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.county} style={c.decision === "ignore" ? { opacity: 0.6 } : undefined}>
                  <td style={{ whiteSpace: "nowrap" }}><b style={{ fontWeight: 600 }}>{c.county}</b>{c.need === "request" && c.portal && <div className="sub" style={{ whiteSpace: "normal", maxWidth: 170 }}>{c.portal.reports ? `its ${c.portal.site ? "own site" : "online portal"} has nothing after ${dateOf(c.portal.newest) || c.portal.newest || "an unknown date"}` : c.portal.site ? "its own site has no reports on file here yet" : "its online portal holds no reports"}</div>}</td>
                  <td>
                    {edit?.county === c.county ? (
                      <span style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                        <input style={{ ...inputStyle, width: 150 }} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Name" aria-label="Contact name" />
                        <input style={{ ...inputStyle, width: 210 }} value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} placeholder="Email address" aria-label="Email address" />
                        <button className="fec-btn sm" onClick={() => save(c.county, { contact: { name: edit.name, email: edit.email, confirmed: true } }).then((ok) => ok && setEdit(null))}>Save</button><button className="tx-linkbtn" onClick={() => setEdit(null)}>cancel</button>
                      </span>
                    ) : (
                      <>
                        {c.contact.name || <span className="sub">no name on file</span>}{c.contact.title && <span className="sub"> · {c.contact.title}</span>}
                        <div className="sub">{c.contact.email || "no email address"}{c.contact.phone ? ` · ${c.contact.phone}` : ""}
                          <Checked contact={c.contact} onRight={() => save(c.county, { contact: { confirmed: true } })} />
                          {" "}<button className="tx-linkbtn" onClick={() => setEdit({ county: c.county, name: c.contact.name, email: c.contact.email })}>change</button></div>
                        {c.contact.note && <div className="sub" style={{ whiteSpace: "normal", maxWidth: 300 }}>{c.contact.note}</div>}
                      </>
                    )}
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {c.need === "portal" ? <span className="sub" title={`${fmtNum(c.portal.reports)} reports on file from the county’s ${c.portal.site ? "own site" : "online portal"}`}>No request needed: its reports come in from the county’s <a className="fec-extlink" href={c.portal.url} target="_blank" rel="noopener noreferrer">{c.portal.site ? "own site" : "online portal"} ↗</a>{c.portal.newest ? `, newest ${dateOf(c.portal.newest) || c.portal.newest}` : ""}</span>
                      : c.decision === "ignore" ? <><span className="sub">Ignored</span> <button className="tx-linkbtn" onClick={() => save(c.county, { decision: "" })}>bring it back</button></>
                      : <><button className="fec-btn sm" onClick={() => { if (!c.decision) save(c.county, { decision: "generate" }); setOpen(c.county); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{c.decision === "generate" ? "Open the request" : "Write the request"}</button> <button className="fec-btn ghost sm" onClick={() => save(c.county, { decision: "ignore" })}>Ignore</button>{c.decision === "generate" && !c.status && <> <button className="tx-linkbtn" onClick={() => save(c.county, { decision: "" })} title="Back to undecided">undo</button></>}</>}
                  </td>
                  <td>
                    {c.need === "request" && c.decision !== "ignore" && (
                      <>
                        <select style={inputStyle} value={c.status} onChange={(e) => save(c.county, { status: e.target.value })} aria-label={`Where the request to ${c.county} County stands`}>{STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                        <div className="sub">{[c.sentAt && `sent ${dateOf(c.sentAt)}`, c.answeredAt && `answered ${dateOf(c.answeredAt)}`, c.receivedAt && `received ${dateOf(c.receivedAt)}`].filter(Boolean).join(" · ")}</div>
                      </>
                    )}
                  </td>
                  <td><input style={{ ...inputStyle, width: 190 }} defaultValue={c.notes} key={`${c.county}-${c.notes}`} onBlur={(e) => e.target.value !== c.notes && save(c.county, { notes: e.target.value })} placeholder="A note to yourself" aria-label={`Note for ${c.county} County`} /></td>
                  <td style={{ whiteSpace: "nowrap" }}>{c.uploaded > 0 && <span>{fmtNum(c.uploaded)} uploaded · </span>}{c.need === "request" && <button className="tx-linkbtn" onClick={() => onUpload?.(c.county)} title="Opens the form that takes a PDF and reads it">Upload PDFs</button>}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={6} className="sub" style={{ padding: 16 }}>No county fits.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <details className="tx-panel tx-more"><summary><b>The letter, before it is filled in</b></summary><div className="sub" style={{ marginTop: 8 }}>Subject: {d.subject}</div><pre style={{ whiteSpace: "pre-wrap", fontFamily: "var(--font-ui)", fontSize: 13, margin: "8px 0 0" }}>{d.letter}</pre></details>
    </>
  );
}
