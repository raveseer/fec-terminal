// The weekly brief: the email the app sends once a week about what the reader follows, shown here before
// it goes out, with its day and hour and an off switch (server/brief.js).
import { useState } from "react";
import { timeAgo } from "./lib.js";
import { post, inputStyle, row, useGet } from "./parts.jsx";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hourText = (h) => `${h % 12 || 12}:00 ${h < 12 ? "am" : "pm"}`;
const when = (t) => new Date(t).toLocaleString(undefined, { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function Brief({ onBills }) {
  const { d, err, reload } = useGet("/api/brief"), [said, setSaid] = useState(null), [busy, setBusy] = useState(false), [sure, setSure] = useState(false), st = d?.status;
  const save = async (change) => { setSaid(null); try { await post("/api/brief", change); reload(); } catch (e) { setSaid(e.message); } };
  const send = async () => {
    setBusy(true); setSaid(null); setSure(false);
    try { await post("/api/brief/send", {}); setSaid("Sent. It should arrive within a minute."); reload(); } catch (e) { setSaid(e.message); } finally { setBusy(false); }
  };
  return (
    <>
      <p className="tx-lede"><b>Weekly brief.</b> One plain email a week about the people, races, counties and bills you follow: new money, late reports, penalties and bill moves. This page shows what the next one would say.</p>
      <div className="tx-panel">
        {err && <div className="fec-error" role="alert">{err}</div>}
        {!d && !err && <span className="fec-spin">Putting the brief together</span>}
        {st && <>
          <div style={row}>
            <label className="fec-check" style={{ fontSize: 14 }}><input type="checkbox" checked={st.on} onChange={(e) => save({ on: e.target.checked })} /> <b>Send the weekly brief</b></label>
            <span className="sub">every</span>
            <select style={inputStyle} value={st.weekday} onChange={(e) => save({ weekday: Number(e.target.value) })} aria-label="Day of the week">{DAYS.map((x, i) => <option key={x} value={i}>{x}</option>)}</select>
            <span className="sub">at</span>
            <select style={inputStyle} value={st.hour} onChange={(e) => save({ hour: Number(e.target.value) })} aria-label="Hour">{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourText(h)}</option>)}</select>
          </div>
          <div className="sub" style={{ marginTop: 8 }}>
            {!st.ready ? <span style={{ color: "var(--warn)" }}>Email is not set up{st.missing.length ? ` (${st.missing.join(" and ")} missing in .env)` : st.problem ? ` (${st.problem})` : ""}, so nothing can be sent. The brief can still be read here.</span>
              : !st.on ? "Switched off: no brief is sent. The app’s other alert email is a separate switch, under the bell."
              : <>The next one goes out <b style={{ color: "var(--bone)" }}>{when(st.nextAt)}</b>, to the address the app already uses for its own warnings{st.recipients > 1 ? ` (${st.recipients} addresses)` : ""}. It is sent to no one else.</>}
            {" "}{st.sentAt ? `The last one was sent ${timeAgo(st.sentAt)}.` : "None has been sent yet."}
            {st.lastError && <div style={{ color: "var(--warn)" }}>The last try failed: {st.lastError}</div>}
          </div>
          <div style={{ ...row, marginTop: 10 }}>
            {!sure ? <button className="fec-btn ghost sm" disabled={busy || !st.ready} onClick={() => setSure(true)} title="Sends the text below to your own address once, now">Send it to me now</button>
              : <><span className="sub">Send this to your own address now? The weekly one still goes out on its day.</span><button className="fec-btn sm" disabled={busy} onClick={send}>Yes, send it</button><button className="fec-btn ghost sm" onClick={() => setSure(false)}>Cancel</button></>}
            <button className="fec-btn ghost sm" onClick={() => navigator.clipboard?.writeText(d.text).then(() => setSaid("Copied."))}>Copy the text</button>
            <button className="fec-btn ghost sm" onClick={reload}>↺ Refresh</button>
            {said && <span className="sub" role="status">{said}</span>}
          </div>
        </>}
      </div>
      {d && (
        <div className="tx-panel">
          <h3 style={{ margin: 0 }}>{d.subject}</h3>
          <div className="sub" style={{ marginTop: 4 }}>{d.follows} Follow more from a candidate’s or PAC’s page, a county race on the County and city campaigns page, or the <button className="tx-linkbtn" onClick={onBills}>bill tracker</button>.</div>
          {d.sections.map((s) => (
            <div key={s.id} style={{ marginTop: 14 }}>
              <h4 style={{ margin: "0 0 4px" }}>{s.title} <span className="sub" style={{ fontWeight: 400 }}>· {s.lines.filter((l) => !l.startsWith("    ")).length || "nothing new"}</span></h4>
              {!s.lines.length ? <div className="sub">{s.none}</div> : <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>{s.lines.map((l, i) => <li key={i} style={{ padding: "4px 0", borderBottom: "1px solid var(--line-soft)", fontSize: 13, paddingLeft: l.startsWith("    ") ? 22 : 0 }} className={l.startsWith("    ") ? "sub" : undefined}>{l.trim()}</li>)}</ul>}
              {s.extra && <div className="sub" style={{ marginTop: 4 }}>{s.extra}</div>}
            </div>))}
          <h4 style={{ margin: "18px 0 4px" }}>The email, exactly as it would be sent</h4>
          <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", margin: 0, padding: 12, background: "var(--ink)", border: "1px solid var(--line)", borderRadius: "var(--radius-sm)", fontSize: 12.5, maxHeight: 420, overflowY: "auto" }}>{`Subject: ${d.subject}\n\n${d.text}`}</pre>
        </div>)}
    </>
  );
}
