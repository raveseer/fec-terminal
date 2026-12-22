// The merge queue: county and city donors who may be the same person as a state or federal donor.
// Nothing here changes a filing. Approving a match only lets the app add that person's local gifts to
// their other giving; it can be undone at any time.
import { useCallback, useEffect, useState } from "react";
import { fmtUSD, fmtNum, timeAgo, getJSON } from "./lib.js";
import { Period } from "./period.jsx";

const post = (url, body) => getJSON(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
const inputStyle = { background: "var(--ink)", color: "var(--bone)", border: "1px solid var(--line)", padding: "7px 10px", fontSize: 13, borderRadius: "var(--radius-sm)", minWidth: 0 };
const LEVEL = { 3: ["strong evidence", "var(--olive)"], 2: ["some evidence", "var(--brass)"], 1: ["name only", "var(--muted)"] };
const Level = ({ n }) => <span className="tx-pill" style={{ borderColor: LEVEL[n]?.[1], color: LEVEL[n]?.[1] }}>{LEVEL[n]?.[0]}</span>;
const place = (x) => [x.city, x.state, x.zip].filter(Boolean).join(" ");
const gifts = (n) => `${fmtNum(n)} gift${n === 1 ? "" : "s"}`;

// One local donor and the people it could be
function QueueItem({ it, busy, onDecide, onOpenDonor }) {
  return (
    <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <div>
          <b style={{ fontWeight: 600 }}>{it.name}</b> <span className="sub">· {it.county} County campaigns · {fmtUSD(it.total)} in {gifts(it.n)}{[it.city, it.zip, it.employer].some(Boolean) ? ` · ${[it.city, it.zip, it.employer].filter(Boolean).join(", ")}` : ""}</span>
          {it.to?.length > 0 && <div className="sub">gave to {it.to.map((t) => `${t.recipient}${t.office ? ` (${t.office})` : ""}`).join("; ")}</div>}
        </div>
        {it.matches.length > 1 && <button className="fec-btn ghost sm" disabled={busy} onClick={() => onDecide([{ local: it.local }], "different")} title="This local donor is none of these people; do not suggest them again">None of these</button>}
      </div>
      {it.matches.map((m) => (
        <div key={m.donorKey} style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap", margin: "8px 0 0 10px", paddingLeft: 10, borderLeft: `3px solid ${LEVEL[m.strength]?.[1]}` }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <button className="tx-linkbtn" style={{ color: "var(--bone)" }} onClick={() => onOpenDonor?.(m.name)} title="Open this donor’s full giving history on the Donors tab">{m.name}</button> <Level n={m.strength} />
            <div className="sub">{[place(m), m.employer].filter(Boolean).join(" · ")}{place(m) || m.employer ? " · " : ""}{fmtUSD(m.total)} in {gifts(m.n)}{m.federal != null ? ` to this candidate (${[m.federal ? `federal ${fmtUSD(m.federal)}` : "", m.stateAmt ? `state ${fmtUSD(m.stateAmt)}` : ""].filter(Boolean).join(", ")})` : m.src ? ` · ${m.src.replace("fec", "federal").replace("tn", "state").replace(",", " and ")}` : ""}</div>
            <div style={{ fontSize: 12 }}>
              {m.pro.length > 0 && <span style={{ color: "var(--olive)" }}>For: {m.pro.join("; ")}. </span>}
              {m.con.length > 0 && <span style={{ color: "var(--warn)" }}>Against: {m.con.join("; ")}.</span>}
              {!m.pro.length && !m.con.length && <span className="sub">Only the name matches.</span>}
            </div>
          </div>
          <span style={{ display: "flex", gap: 6 }}>
            <button className="fec-btn sm" disabled={busy} onClick={() => onDecide([{ local: it.local, donor: m.donorKey }], "same")}>Same donor</button>
            {it.matches.length > 1 ? <button className="fec-btn ghost sm" disabled={busy} onClick={() => onDecide([{ local: it.local, donor: m.donorKey }], "different")} title="Rule out this one and keep the others">Not this one</button>
              : <button className="fec-btn ghost sm" disabled={busy} onClick={() => onDecide([{ local: it.local }], "different")} title="Do not suggest this pair again">Not the same</button>}
          </span>
        </div>
      ))}
    </div>
  );
}

// What the last press did, with a way back
function Undo({ last, onUndo, busy }) {
  if (!last) return null;
  return <div className="tx-note" role="status">{last.text} {last.batch && <button className="tx-linkbtn" disabled={busy} onClick={onUndo}>Undo</button>}</div>;
}
function useDecide(reload) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState(null), [last, setLast] = useState(null);
  const run = async (fn) => { setBusy(true); setErr(null); try { await fn(); await reload(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const say = (r, decision) => setLast({ batch: r.batch, text: decision === "same" ? `${fmtNum(r.changed)} local donor${r.changed === 1 ? "" : "s"} merged.` : `${fmtNum(r.changed)} match${r.changed === 1 ? "" : "es"} ruled out.` });
  return { busy, err, last,
    decide: (items, decision) => run(async () => say(await post("/api/tn/merge", { items, decision }), decision)),
    strong: (filter, expect) => run(async () => say(await post("/api/tn/merge/strong", { ...filter, expect }), "same")),
    undo: (what) => run(async () => { const r = await post("/api/tn/merge/undo", what || { batch: last.batch }); setLast({ text: `${fmtNum(r.changed)} decision${r.changed === 1 ? "" : "s"} undone.` }); }) };
}

// On a candidate's page: the matches among that candidate's own donors
export function CandidateQueue({ queue, reload, onOpenDonor }) {
  const d = useDecide(reload);
  const [hidden, setHidden] = useState(() => new Set()); // decided items leave at once; the totals follow
  useEffect(() => setHidden(new Set()), [queue]);
  const items = queue.items.filter((i) => !hidden.has(i.local)), strong = items.filter((i) => i.strength === 3 && i.matches.length === 1);
  const decide = (list, decision) => { if (decision === "same" || !list[0].donor) setHidden((s) => new Set([...s, ...list.map((x) => x.local)])); return d.decide(list, decision); };
  return (
    <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <h3 className="tx-h" style={{ margin: 0 }}>Possible matches among this candidate’s donors</h3>
          {strong.length > 1 && <button className="fec-btn sm" disabled={d.busy} onClick={() => window.confirm(`Merge all ${strong.length} local donors that have strong evidence and only one possible match? You can undo it.`) && decide(strong.map((i) => ({ local: i.local, donor: i.matches[0].donorKey })), "same")}>Approve the {fmtNum(strong.length)} with strong evidence</button>}
        </div>
        <div className="tx-note" style={{ marginTop: 4 }}>{queue.total ? <>{fmtNum(items.length)} donor{items.length === 1 ? "" : "s"} to the county or city campaign share a name with a donor to the federal or state one. They are listed separately until you say they are the same.{queue.total > queue.items.length ? ` The ${fmtNum(queue.items.length)} best are shown.` : ""}</> : "No local donor here shares a name with a federal or state donor, or you have been through them all."}</div>
        <Undo last={d.last} busy={d.busy} onUndo={() => d.undo()} />
        {d.err && <div className="fec-error" role="alert">{d.err}</div>}
      </div>
      <div style={{ maxHeight: 720, overflowY: "auto" }}>{items.map((it) => <QueueItem key={it.local} it={it} busy={d.busy} onDecide={decide} onOpenDonor={onOpenDonor} />)}</div>
    </div>
  );
}

// Every county
export default function MergeQueue({ onOpenDonor }) {
  const [view, setView] = useState("waiting");
  const [f, setF] = useState({ county: "", strength: "strong", min: "", q: "" }), [offset, setOffset] = useState(0);
  const [data, setData] = useState(null), [done, setDone] = useState(null), [err, setErr] = useState(null);
  const load = useCallback(async () => {
    try {
      if (view === "done") setDone(await getJSON("/api/tn/merge/done"));
      else setData(await getJSON(`/api/tn/merge/queue?${new URLSearchParams({ ...f, offset: String(offset) })}`));
      setErr(null);
    } catch (e) { setErr(e.message); }
  }, [view, f, offset]);
  useEffect(() => { const t = setTimeout(load, 150); return () => clearTimeout(t); }, [load]);
  useEffect(() => { if (!data?.building) return undefined; const t = setInterval(load, 4000); return () => clearInterval(t); }, [data?.building, load]);
  const d = useDecide(load);
  const [hidden, setHidden] = useState(() => new Set()); // a decided donor leaves the list at once; the counts follow
  useEffect(() => setHidden(new Set()), [data]);
  const decide = (list, decision) => { if (decision === "same" || !list[0].donor) setHidden((s) => new Set([...s, ...list.map((x) => x.local)])); return d.decide(list, decision).then(() => setHidden(new Set())); };
  const set = (p) => { setF((x) => ({ ...x, ...p })); setOffset(0); };
  const n = data?.counts || {};
  return (
    <>
      <p className="tx-lede">Is this local donor the same person who gave to a state or federal campaign? Press <b>Same donor</b> and their gifts are added together everywhere in the app. Nothing is merged until you say so, and every decision can be undone.</p>
      <div className="tx-panel">
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div className="tx-seg" role="group" aria-label="Queue or decisions">{[["waiting", "Waiting"], ["done", "Decided"]].map(([v, l]) => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{l}</button>)}</div>
          {view === "waiting" && <>
            <div className="tx-seg" role="group" aria-label="Evidence">{[["strong", "Strong evidence"], ["fair", "Some"], ["weak", "Name only"]].map(([v, l]) => <button key={v} aria-pressed={f.strength === v} onClick={() => set({ strength: v })}>{l}{n[v] != null ? ` (${fmtNum(n[v])})` : ""}</button>)}</div>
            <select style={inputStyle} value={f.county} onChange={(e) => set({ county: e.target.value })} aria-label="County"><option value="">All counties</option>{(data?.counties || []).map((c) => <option key={c.sub} value={c.sub}>{c.name} County</option>)}</select>
            <input style={{ ...inputStyle, width: 170 }} value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Name" aria-label="Name" />
            <label style={{ fontSize: 13, color: "var(--muted)" }}>gave at least $<input style={{ ...inputStyle, width: 80, marginLeft: 4 }} inputMode="numeric" value={f.min} onChange={(e) => set({ min: e.target.value.replace(/\D/g, "") })} aria-label="Smallest local total" /></label>
          </>}
        </div>
        {view === "waiting" && <div className="tx-note">{{ strong: "The name matches, and either only one state or federal donor has it and they live in the same county, or the employer matches too.", fair: "The name matches with one other sign, such as the county or employer. Worth a look.", weak: "Only the name matches. Common names are often different people." }[f.strength]} Press a donor’s name to see their full history first.</div>}
        <Undo last={d.last} busy={d.busy} onUndo={() => d.undo()} />
        {(err || d.err) && <div className="fec-error" role="alert">{d.err || err}</div>}
      </div>
      {view === "waiting" && (data?.building ? <div className="tx-panel"><span className="fec-spin">Comparing the donors; this takes about half a minute after a restart</span></div> : data && (
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "12px 16px", alignItems: "center", flexWrap: "wrap", borderBottom: "1px solid var(--line)" }}>
            <span className="sub">{fmtNum(data.total)} local donor{data.total === 1 ? "" : "s"}, {fmtUSD(data.amount)} in local gifts{data.builtAt ? ` · compared ${timeAgo(data.builtAt)}` : ""}</span><Period cycle="" note="a donor is matched on everything they ever gave" />
            {f.strength === "strong" && data.single > 1 && <button className="fec-btn ghost sm" disabled={d.busy} onClick={() => window.confirm(`Merge ${data.single} local donors at once? Each has strong evidence and only one possible match. You can undo all of them together.`) && d.strong(f, data.single)}>Approve all {fmtNum(data.single)} with a single match</button>}
          </div>
          {data.items.length === 0 && <div className="sub" style={{ padding: 16 }}>Nothing is waiting with these settings.</div>}
          {data.items.filter((it) => !hidden.has(it.local)).map((it) => <QueueItem key={it.local} it={it} busy={d.busy} onDecide={decide} onOpenDonor={onOpenDonor} />)}
          {data.total > 50 && <div className="fec-pager"><button onClick={() => setOffset(Math.max(0, offset - 50))} disabled={!offset}>◂ Prev</button><span className="fec-tag">{fmtNum(offset + 1)}–{fmtNum(Math.min(offset + 50, data.total))} of {fmtNum(data.total)}</span><button onClick={() => setOffset(offset + 50)} disabled={offset + 50 >= data.total}>Next ▸</button></div>}
        </div>
      ))}
      {view === "done" && done && (
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <div className="sub" style={{ padding: "12px 16px" }}>{fmtNum(done.same)} merged, {fmtNum(done.different)} ruled out.</div>
          {done.batches.map((b) => <div key={b.batch} style={{ padding: "6px 16px", fontSize: 13 }}>{fmtNum(b.n)} {b.decision === "same" ? "merged" : "ruled out"} together {timeAgo(b.at)} <button className="tx-linkbtn" disabled={d.busy} onClick={() => window.confirm(`Undo all ${b.n}?`) && d.undo({ batch: b.batch })}>Undo all</button></div>)}
          <div className="fec-table-wrap"><table className="fec-table">
            <thead><tr><th>Local donor</th><th>Decision</th><th>State or federal donor</th><th>When</th><th></th></tr></thead>
            <tbody>
              {done.items.length === 0 && <tr><td colSpan={5} className="sub">Nothing decided yet.</td></tr>}
              {done.items.map((r) => <tr key={`${r.local}${r.donor}`}><td>{r.name}<div className="sub">{r.county} County</div></td><td>{r.decision === "same" ? "same donor" : "not the same"}</td><td>{r.donor === "*" ? <span className="sub">any of the people suggested</span> : r.donorName}</td><td className="sub">{timeAgo(r.at)}</td><td style={{ textAlign: "right" }}><button className="tx-linkbtn" disabled={d.busy} onClick={() => d.undo({ local: r.local, donor: r.donor })}>Undo</button></td></tr>)}
            </tbody>
          </table></div>
        </div>
      )}
    </>
  );
}
