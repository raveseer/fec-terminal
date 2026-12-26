// On a donor's page: the other spellings of the name, and what else is on file under it.
//   DonorSpellings  the stored donors that share the surname and first name, each with the reasons it may or
//                   may not be the same person. Nothing is joined until the reader presses "Same person";
//                   what is joined is added to this page and named at the top of it (server/donorsame.js).
//   DonorJoins      every join in one place, at the top of the Donors tab: what waits for a decision, what is
//                   joined, what is kept apart, each with its own undo
//   DonorOnFile     everything else the app holds under the name: payments received, offices run for, lobbying,
//                   interests disclosed, penalties. Found by name only, and said so.
// Both read the app's own store. Only what the public reports print is shown: no street or ZIP code.
import { useEffect, useState } from "react";
import { fmtUSD, fmtNum, getJSON } from "./lib.js";
import { post, plural } from "./parts.jsx";

const year = (d) => String(d || "").slice(0, 4);
const span = (r) => (year(r.first) && year(r.last) ? (year(r.first) === year(r.last) ? year(r.first) : `${year(r.first)} to ${year(r.last)}`) : "");
const where = (r) => [r.city && r.city.replace(/\w\S*/g, (w) => w[0] + w.slice(1).toLowerCase()), r.state].filter(Boolean).join(", ");
const pad = { padding: "12px 16px", borderBottom: "1px solid var(--line)" };

// One spelling as a block that wraps: the name and what the reports print on the left, the buttons beside it on a
// wide screen and under it on a phone.
function Spelling({ r, busy, onDecide, onOpen, level, base }) {
  return (
    <div style={{ display: "flex", gap: "6px 14px", flexWrap: "wrap", alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--line-soft)" }}>
      <div style={{ flex: "1 1 240px", minWidth: 0 }}>
        <b style={{ fontWeight: 600 }}>{r.name}</b>
        {level === "possible" && <span className="tx-pill" style={{ marginLeft: 6, borderColor: "var(--warn)", color: "var(--warn)" }}>possible</span>}
        <span className="sub"> · {plural(r.gifts, "gift")}, {fmtUSD(r.total)}{span(r) ? `, ${span(r)}` : ""}</span>
        <div className="sub">{[where(r), r.employer && r.employer !== "NULL" ? r.employer : ""].filter(Boolean).join(" · ") || "no city or employer on the reports"}</div>
        {base ? <div className="sub">May be the same person as <b style={{ fontWeight: 600, color: "var(--bone)" }}>{base}</b>.</div> : null}
        {(r.why?.length > 0 || r.against?.length > 0) && <div className="sub">{r.why.length ? `For: ${r.why.join(", ")}.` : ""}{r.against.length ? ` Against: ${r.against.join(", ")}.` : ""}{r.decision === "different" ? " You said this is not the same person." : ""}</div>}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {r.decision === "same" ? <button className="fec-btn ghost sm" disabled={busy} onClick={() => onDecide(r.key, "separate")} title="Take this spelling out again">Separate</button>
          : <>
            <button className="fec-btn" style={{ padding: "4px 12px", fontSize: 12.5 }} disabled={busy} onClick={() => onDecide(r.key, "same")} title="Counts this spelling as the same person from now on">Same person</button>
            {r.decision === "different" ? <button className="fec-btn ghost sm" disabled={busy} onClick={() => onDecide(r.key, "")}>Undo</button>
              : <button className="fec-btn ghost sm" disabled={busy} onClick={() => onDecide(r.key, "different")} title="Keeps this spelling apart, and stops offering it">Not the same</button>}
          </>}
        {onOpen && <button className="tx-linkbtn" onClick={() => onOpen(r.key)} title="Open this spelling by itself">open ▸</button>}
      </div>
    </div>
  );
}
// A donor's page sits in a wide table on a phone: this keeps a block at the left edge and no wider than the screen.
const fit = { position: "sticky", left: 0, maxWidth: "calc(100vw - 56px)" };

// onChanged: the reader joined or separated a spelling, so the page's totals are read again
export function DonorSpellings({ donorKey, onChanged, onOpen }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  useEffect(() => { let live = true; setD(null); setErr(null); getJSON(`/api/donors/variants?key=${encodeURIComponent(donorKey)}`).then((x) => { if (live) setD(x); }).catch((e) => { if (live) setErr(e.message); }); return () => { live = false; }; }, [donorKey]);
  // one spelling, or several at once; "separate" takes a spelling out of the person again
  const decide = async (other, decision) => { setBusy(true); setErr(null); try { setD(await post("/api/donors/same", decision === "separate" ? { key: other, decision } : { key: donorKey, others: [].concat(other), decision }).then((x) => (decision === "separate" ? getJSON(`/api/donors/variants?key=${encodeURIComponent(donorKey)}`) : x))); onChanged?.(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  if (err) return <div style={pad}><div className="fec-error" role="alert">{err}</div></div>;
  if (!d || !d.person) return null;
  const n = d.joined.length + d.likely.length + d.possible.length + d.unlikely.length;
  if (!n && !d.local) return null;
  const list = (rows, level) => rows.map((r) => <Spelling key={r.key} r={r} level={level} busy={busy} onDecide={decide} onOpen={onOpen} />);
  return (
    <div style={pad}>
      <div style={fit}>
        <div className="fec-ai-label">Other spellings of this name</div>
        <div className="sub" style={{ marginBottom: 6 }}>A donor is stored by the name and state a report prints, so one person can be several entries. Nothing is added to this page until you press “Same person”. Every join is also listed under “Joined names” at the top of this tab.</div>
        {d.joined.length > 0 && <><div style={{ fontSize: 13, fontWeight: 600, margin: "8px 0 2px" }}>Counted on this page: you said {d.joined.length === 1 ? "this is" : "these are"} the same person</div>{list(d.joined, "joined")}</>}
        {d.likely.length > 0 && <>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", margin: "10px 0 2px" }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>Likely the same person <span className="sub" style={{ fontWeight: 400 }}>· not counted on this page</span></span>
            {d.likely.length > 1 && <button className="fec-btn" style={{ padding: "4px 12px", fontSize: 12.5 }} disabled={busy} onClick={() => decide(d.likely.map((r) => r.key), "same")} title="Joins every spelling listed here as likely">All {d.likely.length} are the same person</button>}
          </div>
          {list(d.likely, "likely")}
        </>}
        {d.possible.length > 0 && <><div style={{ fontSize: 13, fontWeight: 600, margin: "10px 0 2px" }}>Possible <span className="sub" style={{ fontWeight: 400 }}>· the name matches and little else is known</span></div>{list(d.possible, "possible")}</>}
        {d.unlikely.length > 0 && <details style={{ marginTop: 10 }}><summary className="sub" style={{ cursor: "pointer" }}>{plural(d.unlikely.length, "other entry", "other entries")} with the same name, probably someone else</summary>{list(d.unlikely, "unlikely")}</details>}
        {d.local && <div className="sub" style={{ marginTop: 10 }}>County and city reports list {plural(d.local.gifts, "gift")} ({fmtUSD(d.local.total)}) under this name, in {plural(d.local.accounts, "campaign account")}. They are matched to a donor in the <a className="fec-extlink" href="#/tennessee/merge">merge queue</a>, and count here only after you approve them there.</div>}
      </div>
    </div>
  );
}

// Every join in one place, on the Donors tab: what waits for a decision (the likely spellings of the donors that
// are tracked or already joined), the names that are joined, and the ones kept apart. Each has its own undo.
// `tick` changes when a join was made somewhere else on the tab, so the list is read again.
export function DonorJoins({ tick = 0, onChanged, onOpen }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false); const [open, setOpen] = useState(false);
  useEffect(() => { let live = true; getJSON("/api/donors/joins").then((x) => { if (live) { setD(x); setErr(null); } }).catch((e) => { if (live) setErr(e.message); }); return () => { live = false; }; }, [tick]);
  const send = async (body) => { setBusy(true); setErr(null); try { const r = await post("/api/donors/same", body); setD(r.all); onChanged?.(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  if (!d && !err) return null;
  const n = d ? { wait: d.waiting.length, groups: d.groups.length, apart: d.apart.length } : { wait: 0, groups: 0, apart: 0 };
  if (d && !n.wait && !n.groups && !n.apart) return null;
  const shown = open || n.wait > 0, who = (x) => `${x.name} (${x.state || "no state"})`;
  return (
    <div className="tx-panel" style={{ marginTop: 10, padding: "10px 14px", borderColor: n.wait ? "var(--brass)" : undefined }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <b>Joined names</b>
        <span className="sub">{n.wait ? `${plural(n.wait, "likely match", "likely matches")} waiting for you · ` : ""}{n.groups ? `${plural(n.groups, "person", "people")} joined` : "nothing joined yet"}{n.apart ? ` · ${n.apart} kept apart` : ""}</span>
        <button className="fec-btn ghost sm" style={{ marginLeft: "auto" }} aria-expanded={shown} onClick={() => setOpen(!shown)}>{shown ? "Hide ▴" : "Show ▾"}</button>
      </div>
      {err && <div className="fec-error" role="alert" style={{ marginTop: 8 }}>{err}</div>}
      {shown && d && (
        <div style={{ marginTop: 6 }}>
          <div className="sub">One person can be stored under several spellings. Joining them adds their gifts together on the donor’s page and on the tracked list, and new gifts under any of them count as new. Nothing is joined until you press a button, and every decision can be undone here.</div>
          {n.wait > 0 && <>
            <div style={{ fontSize: 13, fontWeight: 600, margin: "10px 0 0" }}>Waiting for you <span className="sub" style={{ fontWeight: 400 }}>· likely the same person as a donor you track or have joined</span></div>
            {d.waiting.map((w) => <Spelling key={`${w.key}|${w.other.key}`} r={w.other} base={who(w)} level="likely" busy={busy} onOpen={onOpen} onDecide={(other, decision) => send({ key: w.key, others: [other], decision })} />)}
          </>}
          {n.groups > 0 && <>
            <div style={{ fontSize: 13, fontWeight: 600, margin: "12px 0 0" }}>Joined by you</div>
            {d.groups.map((g) => (
              <div key={g.keys.map((k) => k.key).join("|")} style={{ padding: "8px 0", borderTop: "1px solid var(--line-soft)" }}>
                <div><b style={{ fontWeight: 600 }}>{g.keys[0].name}</b> <span className="sub">· {plural(g.keys.length, "spelling")} · {plural(g.gifts, "gift")}, {fmtUSD(g.total)} in all{g.tracked ? " · tracked" : ""}</span></div>
                {g.keys.map((k) => (
                  <div key={k.key} style={{ display: "flex", gap: "4px 12px", flexWrap: "wrap", alignItems: "center", padding: "3px 0 3px 12px" }}>
                    <span style={{ flex: "1 1 220px", minWidth: 0 }} className="sub"><span style={{ color: "var(--bone)" }}>{k.name}</span> · {[where(k), k.employer].filter(Boolean).join(" · ")} · {plural(k.gifts, "gift")}, {fmtUSD(k.total)}</span>
                    <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <button className="fec-btn ghost sm" disabled={busy} onClick={() => send({ key: k.key, decision: "separate" })} title="Take this spelling out of this person again">Separate</button>
                      {onOpen && <button className="tx-linkbtn" onClick={() => onOpen(k.key)}>open ▸</button>}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </>}
          {n.apart > 0 && <details style={{ marginTop: 10 }}><summary className="sub" style={{ cursor: "pointer" }}>{plural(n.apart, "pair")} you said are not the same person</summary>
            {d.apart.map((p) => <div key={`${p.a.key}|${p.b.key}`} style={{ display: "flex", gap: "4px 12px", flexWrap: "wrap", alignItems: "center", padding: "6px 0", borderTop: "1px solid var(--line-soft)" }}>
              <span style={{ flex: "1 1 220px", minWidth: 0 }} className="sub"><span style={{ color: "var(--bone)" }}>{who(p.a)}</span> and <span style={{ color: "var(--bone)" }}>{who(p.b)}</span></span>
              <button className="fec-btn ghost sm" disabled={busy} onClick={() => send({ key: p.a.key, others: [p.b.key], decision: "" })}>Undo</button>
            </div>)}
          </details>}
        </div>
      )}
    </div>
  );
}

// "RIVERS, DANA M. MRS." as someone would type it: Dana Rivers
const cap = (w) => w.toLowerCase().replace(/(^|[\s'’-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
export const typedName = (name) => { const [last, rest = ""] = String(name || "").split(","); const first = rest.trim().split(/\s+/)[0] || ""; return first ? `${cap(first)} ${cap(last.trim())}` : String(name || "").trim(); };

export function DonorOnFile({ name, cycle, onEverything }) {
  const q = typedName(name);
  const [d, setD] = useState(null); const [err, setErr] = useState(null);
  useEffect(() => { let live = true; setD(null); setErr(null); if (q.length < 3) return undefined; getJSON(`/api/profile?${new URLSearchParams({ q, cycle: cycle || "", cap: "50" })}`).then((x) => { if (live) setD(x); }).catch((e) => { if (live) setErr(e.message); }); return () => { live = false; }; }, [q, cycle]);
  if (err) return <div style={pad}><div className="fec-ai-label">Also on file under this name</div><div className="sub">{err}</div></div>;
  if (!d) return null;
  // the gifts are this page already; what is listed here is everything else the name brings up
  const kinds = (d.matched || []).filter((m) => m.kind !== "donor"), sections = (d.sections || []).filter((s) => s.id !== "gave" && s.count > 0);
  if (!kinds.length && !sections.length) return null;
  return (
    <div style={pad}>
      <div className="fec-ai-label">Also on file under this name</div>
      <div className="sub" style={{ marginBottom: 6 }}>Found by the name “{q}” only, so some of it may belong to another person with the same name. {d.period?.cycle ? `Figures are for ${d.period.label}.` : "Figures are for every year on file."}</div>
      {kinds.length > 0 && <div style={{ fontSize: 13, marginBottom: 6 }}>{kinds.map((m) => <div key={m.kind}><b style={{ fontWeight: 600 }}>{m.title}:</b> {m.items.slice(0, 6).map((it, i) => <span key={it.id}>{i ? "; " : ""}{onEverything ? <button className="tx-linkbtn" onClick={() => onEverything(q, it.id)} title="Open everything on file under this entry">{it.name}</button> : it.name}{it.sub ? <span className="sub"> ({it.sub})</span> : null}</span>)}{m.items.length > 6 ? <span className="sub"> and {fmtNum(m.items.length - 6)} more</span> : null}</div>)}</div>}
      {sections.map((s) => (
        <div key={s.id} style={{ marginTop: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{s.title} <span className="sub" style={{ fontWeight: 400 }}>· {fmtNum(s.count)}{s.total ? ` · ${fmtUSD(s.total)}` : ""}</span></div>
          <div className="fec-table-wrap"><table className="fec-table"><tbody>
            {s.rows.slice(0, 3).map((r, i) => <tr key={i}><td style={{ whiteSpace: "nowrap" }} className="sub">{r.date || "—"}</td><td>{r.who}{r.other ? <span className="sub"> · {r.other}</span> : null}<div className="sub">{r.what}</div></td><td className="amt">{r.amount != null ? fmtUSD(r.amount) : ""}</td></tr>)}
          </tbody></table></div>
        </div>
      ))}
      {onEverything && <div style={{ marginTop: 8 }}><button className="tx-linkbtn" style={{ fontWeight: 600 }} onClick={() => onEverything(q)}>Everything on file under “{q}” ▸</button></div>}
    </div>
  );
}
