// The review workbench: each row the reader held back, beside the page it was read from.
// Approve it, fix it or reject it, one at a time or several together, and take the last batch back.
// Nothing is decided here by the app: a held row counts toward no total until the reader approves or fixes it
// (server/review.js keeps every decision and what the row was before).
import { useCallback, useEffect, useMemo, useState } from "react";
import { fmtUSD, fmtNum, timeAgo, getJSON } from "./lib.js";
import { post, qs, inputStyle, row, Seg, Pager, plural } from "./parts.jsx";
import { flagText, placeOf, Typed } from "./Local.jsx";
import { usePlace } from "./PlaceBar.jsx";
import { placeText, placeParam } from "./place.js";

const KIND = { contribution: "Gift", inkind: "In-kind gift", loan: "Loan", expenditure: "Payment" };
const FIELD = [["name", "Name", 260], ["amount", "Amount", 110], ["date", "Date (YYYY-MM-DD)", 140], ["kind", "Type", 130], ["address", "Street", 220], ["city", "City", 140], ["state", "State", 60], ["zip", "ZIP", 80], ["occupation", "Occupation", 160], ["employer", "Employer", 180], ["purpose", "Purpose", 220]];
const draftOf = (r) => Object.fromEntries(FIELD.map(([k]) => [k, r?.[k] ?? ""]));
const changed = (r, f) => Object.fromEntries(FIELD.filter(([k]) => String(f[k] ?? "") !== String(r[k] ?? "")).map(([k]) => [k, f[k]]));
const reasonText = (k) => (k.startsWith("readers_disagree_on_") ? `the two readings disagree on the ${k.slice(20).split(":")[0]}` : flagText(k));

function Page({ r }) {
  const [n, setN] = useState(r.page || 1), [typed, setTyped] = useState(null), [bad, setBad] = useState(false);
  useEffect(() => { setN(r.page || 1); setBad(false); }, [r.id, r.page]);
  useEffect(() => { let live = true; setTyped(null); if (r.typed) getJSON(`/api/tn/local/doc/${r.docId}`).then((x) => live && setTyped(x.typed || {})).catch(() => live && setTyped({})); return () => { live = false; }; }, [r.docId, r.typed]);
  if (r.typed) return typed ? <Typed t={typed} /> : <span className="fec-spin">Loading what the filer typed</span>;
  const pages = r.pages || n;
  return (
    <div>
      <div style={{ ...row, justifyContent: "space-between", marginBottom: 6 }}>
        <span className="sub">Page {n}{r.pages ? ` of ${r.pages}` : ""}{r.page ? (n === r.page ? " · where this row was read" : ` · the row was read on page ${r.page}`) : " · the reader did not note a page for this row"}</span>
        <span style={row}>
          <button className="fec-btn ghost sm" disabled={n <= 1} onClick={() => { setBad(false); setN(n - 1); }}>◂ Page</button>
          <button className="fec-btn ghost sm" disabled={n >= pages} onClick={() => { setBad(false); setN(n + 1); }}>Page ▸</button>
          <a className="fec-extlink" href={`/api/tn/local/doc/${r.docId}/pdf#page=${n}`} target="_blank" rel="noopener noreferrer">Open the PDF ↗</a>
        </span>
      </div>
      {bad ? <div className="tx-note warn">This page’s picture could not be made. Open the PDF to check the row.</div>
        : <a href={`/api/tn/local/doc/${r.docId}/page/${n}`} target="_blank" rel="noopener noreferrer" title="Open the page picture at full size"><img key={`${r.docId}-${n}`} src={`/api/tn/local/doc/${r.docId}/page/${n}`} alt={`Page ${n} of the report`} onError={() => setBad(true)} style={{ width: "100%", border: "1px solid var(--line)", borderRadius: "var(--radius-sm)", background: "#fff", display: "block" }} /></a>}
    </div>
  );
}

export default function Review({ onOpenLocal }) {
  const [f, setF] = useState({ county: "", reason: "", sort: "amount", min: "", q: "" }), [off, setOff] = useState(0);
  const [d, setD] = useState(null), [err, setErr] = useState(null), [said, setSaid] = useState(null), [busy, setBusy] = useState(false);
  const [at, setAt] = useState(0), [picked, setPicked] = useState(() => new Set()), [draft, setDraft] = useState(null);
  // the counties picked on the Tennessee map: their entries only (the state's late reports name no county)
  const [place, setPlace] = usePlace(), placeKey = place.join("|");
  useEffect(() => { setOff(0); }, [placeKey]);
  const url = `/api/tn/local/held?${qs({ ...f, county: place.length === 1 ? place[0] : place.length ? "" : f.county, counties: place.length > 1 ? placeParam(place) : "", offset: off || "" })}`;
  const load = useCallback((keep) => getJSON(url).then((x) => { setD(x); setErr(null); setPicked(new Set()); setAt((i) => (keep ? Math.min(i, Math.max(0, x.rows.length - 1)) : 0)); }).catch((e) => setErr(e.message)), [url]);
  useEffect(() => { const t = setTimeout(() => load(false), 200); return () => clearTimeout(t); }, [load]);
  const cur = d?.rows[at] || null;
  useEffect(() => { setDraft(cur ? draftOf(cur) : null); }, [cur?.id]); // eslint-disable-line
  const fix = useMemo(() => (cur && draft ? changed(cur, draft) : {}), [cur, draft]);
  const set = (k, v) => { setOff(0); setF((x) => ({ ...x, [k]: v })); };
  const send = async (items, words) => {
    setBusy(true); setSaid(null);
    try {
      const r = await post("/api/tn/local/held/decide", { items });
      setSaid(`${words(r.done)}${r.skipped.length ? ` ${plural(r.skipped.length, "row")} left as ${r.skipped.length === 1 ? "it was" : "they were"}: ${r.skipped[0].why}.` : ""}`);
      await load(true);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const one = (action) => cur && send([{ id: cur.id, action, ...(action === "fix" ? { fields: fix } : {}) }], (n) => (!n ? "Nothing changed." : action === "approve" ? "Approved: it now counts." : action === "fix" ? "Fix saved: the corrected row now counts." : "Rejected: it will not count."));
  const many = (action) => picked.size && send([...picked].map((id) => ({ id, action })), (n) => `${plural(n, "row")} ${action === "approve" ? "approved" : "rejected"}.`);
  const undo = async () => { setBusy(true); setSaid(null); try { const r = await post("/api/tn/local/held/undo", {}); setSaid(`Put back ${plural(r.restored, "row")} as ${r.restored === 1 ? "it was" : "they were"}${r.skipped.length ? `; ${plural(r.skipped.length, "row")} had been changed again and ${r.skipped.length === 1 ? "was" : "were"} left` : ""}.`); await load(true); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const last = d?.undo?.[0];
  const allPicked = d?.rows.length > 0 && d.rows.every((r) => picked.has(r.id));
  return (
    <div>
      <div className="tx-panel">
        <h3 style={{ margin: 0 }}>Review held entries</h3>
        <div className="sub" style={{ marginTop: 6, maxWidth: 900 }}>
          These are the rows the reader was not sure of. A held row is counted in no total. It starts to count only when you approve it or save a fix here; a rejected row never counts. The app approves nothing by itself.
        </div>
        {d && <div className="tx-kpis">
          <div className="tx-kpi"><span>Held rows</span><b>{fmtNum(d.all)}</b></div>
          <div className="tx-kpi"><span>Held money, not counted</span><b>{fmtUSD(d.allAmount)}</b></div>
          <div className="tx-kpi"><span>Shown with these filters</span><b>{fmtNum(d.total)}</b><small>{fmtUSD(d.amount)}</small></div>
        </div>}
        <div style={{ ...row, marginTop: 10 }}>
          <select style={inputStyle} value={place.length === 1 ? place[0] : place.length ? "" : f.county} onChange={(e) => { const v = e.target.value; if (v && v !== "State") { set("county", ""); setPlace([v]); } else { setPlace([]); set("county", v); } }} aria-label="County">
            <option value="">{place.length > 1 ? placeText(place) : "Every county"}</option>
            {(d?.counties || []).map((c) => <option key={c.county} value={c.county}>{c.county === "State" ? "State late reports" : c.county} ({fmtNum(c.n)})</option>)}
          </select>
          <select style={{ ...inputStyle, maxWidth: 330 }} value={f.reason} onChange={(e) => set("reason", e.target.value)} aria-label="Why it was held">
            <option value="">Held for any reason</option>
            {(d?.reasons || []).map((x) => <option key={x.reason} value={x.reason}>{reasonText(x.reason)} ({fmtNum(x.n)})</option>)}
          </select>
          <input style={{ ...inputStyle, width: 190 }} placeholder="Donor, payee or filer" value={f.q} onChange={(e) => set("q", e.target.value)} aria-label="Name" />
          <input style={{ ...inputStyle, width: 120 }} placeholder="At least $" inputMode="decimal" value={f.min} onChange={(e) => set("min", e.target.value.replace(/[^\d.]/g, ""))} aria-label="Smallest amount" />
          <Seg label="Order" value={f.sort} onChange={(v) => set("sort", v)} options={[["amount", "Largest first"], ["report", "Report by report"], ["small", "Smallest first"]]} />
        </div>
        <div style={{ ...row, marginTop: 10 }}>
          <button className="fec-btn ghost sm" disabled={busy || !last} onClick={undo} title={last ? "Puts every row of your last batch back exactly as it was" : "Nothing to take back yet"}>
            ↶ Undo{last ? ` the last batch (${[last.approved && `${last.approved} approved`, last.fixed && `${last.fixed} fixed`, last.rejected && `${last.rejected} rejected`].filter(Boolean).join(", ")}, ${timeAgo(last.at)})` : ""}
          </button>
          {said && <span className="sub" role="status">{said}</span>}
        </div>
        {err && <div className="fec-error" role="alert">{err}</div>}
      </div>

      {!d && !err && <div className="tx-panel"><span className="fec-spin">Loading the held rows</span></div>}
      {d && !d.rows.length && <div className="tx-panel"><div className="fec-empty">{d.all ? "No held row fits these filters." : "Nothing is held for review."}</div></div>}
      {cur && draft && (
        <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.15fr) minmax(0, 1fr)", gap: 18, alignItems: "start" }} className="rv-grid">
            <div style={{ position: "sticky", top: 70 }}><Page r={cur} /></div>
            <div>
              <div className="sub">Row {fmtNum(off + at + 1)} of {fmtNum(d.total)}</div>
              <h3 style={{ margin: "2px 0 0" }}>{KIND[cur.kind] || cur.kind}: {cur.name || "(no name read)"} · {fmtUSD(cur.amount)}</h3>
              <div className="sub" style={{ marginTop: 4 }}>
                In the report of {cur.filerId && onOpenLocal ? <button className="tx-linkbtn" onClick={() => onOpenLocal(cur.filerId)}>{cur.filer || "an unlisted filer"}</button> : (cur.filer || "an unlisted filer")}{cur.office ? `, ${cur.office}` : ""} · {placeOf(cur.county)} · {cur.report || "report"} · filed {cur.submitted || "—"}
                {cur.periodStart && <> · covers {cur.periodStart} to {cur.periodEnd || "—"}</>}
              </div>
              <div className="tx-note warn" style={{ marginTop: 10 }}>
                <b>Why it was held</b>
                <ul style={{ paddingLeft: 18, margin: "4px 0 0" }}>{(cur.flags.length ? cur.flags : ["held_without_a_reason_on_file"]).map((x) => <li key={x}>{flagText(x)}</li>)}</ul>
              </div>
              <form onSubmit={(e) => { e.preventDefault(); if (Object.keys(fix).length) one("fix"); else one("approve"); }} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, alignItems: "end" }}>
                {FIELD.map(([k, label, w]) => (
                  <label key={k} style={{ fontSize: 11, color: k in fix ? "var(--brass)" : "var(--muted)" }}>{label}{k in fix ? " · changed" : ""}
                    {k === "kind"
                      ? <select style={{ ...inputStyle, width: w, display: "block" }} value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })}>{Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                      : <input style={{ ...inputStyle, width: w, display: "block" }} inputMode={k === "amount" ? "decimal" : undefined} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />}
                  </label>))}
              </form>
              {cur.original && <div className="sub" style={{ marginTop: 6 }}>Fixed once before. The reader first had: {cur.original.name || "no name"}, {fmtUSD(cur.original.amount)}, {cur.original.date || "no date"}.</div>}
              <div style={{ ...row, marginTop: 12 }}>
                {Object.keys(fix).length > 0
                  ? <><button className="fec-btn" disabled={busy} onClick={() => one("fix")}>Save the fix and count it</button><button className="fec-btn ghost sm" disabled={busy} onClick={() => setDraft(draftOf(cur))}>Put the fields back</button></>
                  : <button className="fec-btn" disabled={busy} onClick={() => one("approve")} title="The row is right as read: count it">Approve as read</button>}
                <button className="fec-btn ghost" disabled={busy} onClick={() => one("reject")} title="The row is wrong or not a real entry: never count it">Reject</button>
                <button className="fec-btn ghost sm" disabled={at >= d.rows.length - 1} onClick={() => setAt(at + 1)}>Skip ▸</button>
                <button className="fec-btn ghost sm" disabled={at <= 0} onClick={() => setAt(at - 1)}>◂ Back</button>
              </div>
              <div className="sub" style={{ marginTop: 8 }}>Change any field above to fix the row; the reader’s own reading is kept beside your fix.</div>
            </div>
          </div>
        </div>
      )}
      {d?.rows.length > 0 && (
        <div className="tx-panel">
          <div style={{ ...row, justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>This batch <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {plural(d.rows.length, "row")}</span></h3>
            <span style={row}>
              <span className="sub">{picked.size ? `${plural(picked.size, "row")} ticked` : "Tick rows to decide several together"}</span>
              <button className="fec-btn sm" disabled={busy || !picked.size} onClick={() => many("approve")}>Approve the ticked rows</button>
              <button className="fec-btn ghost sm" disabled={busy || !picked.size} onClick={() => many("reject")}>Reject the ticked rows</button>
            </span>
          </div>
          <div className="fec-table-wrap" style={{ marginTop: 8 }}>
            <table className="fec-table">
              <thead><tr>
                <th><input type="checkbox" aria-label="Tick every row in this batch" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(d.rows.map((r) => r.id)))} /></th>
                <th>Name</th><th className="amt">Amount</th><th>Date</th><th>Type</th><th>Report of</th><th>County</th><th>Page</th><th>Why held</th>
              </tr></thead>
              <tbody>{d.rows.map((r, i) => (
                <tr key={r.id} style={i === at ? { outline: "1px solid var(--brass)", outlineOffset: -1 } : undefined}>
                  <td><input type="checkbox" aria-label={`Tick ${r.name || "this row"}`} checked={picked.has(r.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} /></td>
                  <td><button className="tx-linkbtn" onClick={() => { setAt(i); window.scrollTo({ top: 0, behavior: "smooth" }); }} title="Show this row beside its page">{r.name || "(no name read)"}</button></td>
                  <td className="amt">{fmtUSD(r.amount)}</td><td>{r.date || "—"}</td><td>{KIND[r.kind] || r.kind}</td>
                  <td>{r.filer || "—"}</td><td>{r.county === "State" ? "State" : r.county}</td><td>{r.page || "—"}</td>
                  <td className="sub">{r.flags.map(reasonText).filter((x, j, a) => a.indexOf(x) === j).join("; ")}</td>
                </tr>))}</tbody>
            </table>
          </div>
          <Pager offset={off} size={d.size} total={d.total} onGo={(o) => { setOff(o); window.scrollTo({ top: 0 }); }} />
        </div>
      )}
    </div>
  );
}
