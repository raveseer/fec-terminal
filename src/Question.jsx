// A question in plain English, answered from the app's own records (server/question.js).
// The local model picks which look-ups to run and writes the sentences; every figure comes from a look-up,
// and the records and links it rests on are shown under the answer so it can be checked.
import { useEffect, useRef, useState } from "react";
import { getJSON } from "./lib.js";
import { inputStyle, row } from "./parts.jsx";

const LOOKUP = { county_officials_money: "county campaign accounts and their donors", everything_on_file: "everything on file under a name", bill: "the bill tracker", comptroller_reports: "the Comptroller’s reports", penalties: "the Registry’s penalties" };
const said = (args) => Object.values(args || {}).filter((v) => typeof v === "string" && v).join(", ");

export default function Question() {
  const [q, setQ] = useState(""), [info, setInfo] = useState(null), [busy, setBusy] = useState(false), [steps, setSteps] = useState([]), [out, setOut] = useState(null), [err, setErr] = useState(null), stop = useRef(null);
  useEffect(() => { getJSON("/api/question").then(setInfo).catch(() => {}); return () => stop.current?.abort(); }, []);
  const ask = async (text) => {
    const question = String(text ?? q).trim();
    if (question.length < 5 || busy) return;
    setQ(question); setBusy(true); setSteps([]); setOut(null); setErr(null);
    const ctl = new AbortController(); stop.current = ctl;
    try {
      const res = await fetch("/api/question", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }), signal: ctl.signal });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message || `The question could not be asked (HTTP ${res.status}).`);
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop();
        for (const l of lines) {
          if (!l.trim()) continue;
          let ev; try { ev = JSON.parse(l); } catch { continue; }
          if (ev.type === "status") setSteps((s) => [...s, { note: ev.note }]);
          else if (ev.type === "step") setSteps((s) => [...s, { tool: ev.tool, args: ev.args }]);
          else if (ev.type === "tool_result") setSteps((s) => s.map((x, i) => (i === s.length - 1 && x.tool === ev.tool ? { ...x, found: ev.summary } : x)));
          else if (ev.type === "answer") setOut(ev);
          else if (ev.type === "error") setErr(ev.message);
        }
      }
    } catch (e) { if (e.name !== "AbortError") setErr(e.message); } finally { setBusy(false); stop.current = null; }
  };
  return (
    <div className="tx-panel" style={{ marginBottom: 14 }}>
      <h3 style={{ margin: 0 }}>Ask a question <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· answered from this app’s own records</span></h3>
      <form style={{ ...row, marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input style={{ ...inputStyle, flex: "1 1 420px" }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="For example: who funds Washington County commissioners?" aria-label="Your question" maxLength={400} />
        <button className="fec-btn" disabled={busy || q.trim().length < 5}>{busy ? "Looking…" : "Ask"}</button>
        {busy && <button type="button" className="fec-btn ghost sm" onClick={() => stop.current?.abort()}>Stop</button>}
      </form>
      {!out && !busy && info && <div className="sub" style={{ marginTop: 8 }}>Try: {info.examples.map((x, i) => <span key={x}>{i > 0 && " · "}<button className="tx-linkbtn" onClick={() => ask(x)}>{x}</button></span>)}</div>}
      <div className="sub" style={{ marginTop: 6 }}>The local model{info?.model ? ` (${info.model})` : ""} only chooses what to look up and writes the sentences. It reads the app’s records and changes nothing; it asks no outside site. When the records hold no answer, it says so.</div>
      {(busy || steps.length > 0) && (
        <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0", fontSize: 12.5 }}>
          {steps.map((s, i) => <li key={i} className="sub">{s.tool ? <>Looked in {LOOKUP[s.tool] || s.tool}{said(s.args) ? ` for “${said(s.args)}”` : ""}{s.found ? `: ${s.found}` : "…"}</> : s.note}</li>)}
          {busy && <li><span className="fec-spin">Working</span></li>}
        </ul>)}
      {err && <div className="fec-error" role="alert" style={{ marginTop: 8 }}>{err}</div>}
      {out && (
        <div style={{ marginTop: 10 }}>
          <div className={out.cannot ? "tx-note warn" : "tx-note"} style={{ fontSize: 14, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>{out.answer}</div>
          {out.facts?.length > 0 && <>
            <div style={{ fontSize: 13, fontWeight: 600, marginTop: 10 }}>What the records say <span className="sub" style={{ fontWeight: 400 }}>· read straight from the app, not written by the model</span></div>
            {out.facts.map((f, i) => <div key={i} style={{ marginTop: 6 }}><div style={{ fontSize: 13, color: "var(--bone)" }}>{f.title}</div><ul style={{ paddingLeft: 18, margin: "2px 0 0", fontSize: 13 }}>{f.lines.filter(Boolean).map((l, j) => <li key={j} className="sub">{l}</li>)}</ul></div>)}
          </>}
          {out.links?.length > 0 && <>
            <div style={{ fontSize: 13, fontWeight: 600, marginTop: 10 }}>Where to check it</div>
            <ul style={{ paddingLeft: 18, margin: "2px 0 0", fontSize: 13 }}>{out.links.map((l) => <li key={l.href}><a className="fec-extlink" href={l.href} {...(l.href.startsWith("#") ? { onClick: (e) => { e.preventDefault(); history.pushState(null, "", l.href); window.dispatchEvent(new PopStateEvent("popstate")); window.scrollTo({ top: 0 }); } } : { target: "_blank", rel: "noopener noreferrer" })}>{l.label}{l.href.startsWith("#") ? "" : " ↗"}</a></li>)}</ul>
          </>}
          {out.model && <div className="sub" style={{ marginTop: 8 }}>Sentences by {out.model}. Check a figure against its link before you rely on it.</div>}
        </div>)}
    </div>
  );
}
