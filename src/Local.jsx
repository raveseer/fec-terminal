// Tennessee → Local: county and city campaign filings from the county election commissions that
// publish online, plus the reader that turns scanned paper reports into rows and the queue where a
// person confirms what the reader was not sure of.
import { go } from "./route.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { fmtUSD, fmtNum, timeAgo, downloadCSV, getJSON } from "./lib.js";
import { useGet, qs, plural } from "./parts.jsx";
import { Period, useCycle } from "./period.jsx";
import { usePlace } from "./PlaceBar.jsx";
import { placeText, placeParam } from "./place.js";

const post = (url, body) => getJSON(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
const inputStyle = { background: "var(--ink)", color: "var(--bone)", border: "1px solid var(--line)", padding: "7px 10px", fontSize: 13, borderRadius: "var(--radius-sm)", minWidth: 0 };

// Background reading: once switched on the reader works through every waiting report, resumes by
// itself after a restart, and can be kept to certain hours (the models share this machine).
function AutoReader({ r, p, reload, onErr }) {
  const [draft, setDraft] = useState(null);
  const v = draft || r.autoCfg || {};
  const save = async (patch) => {
    const next = { ...v, ...patch };
    setDraft(next);
    try { await post("/api/tn/local/reader/auto", next); await reload(); setDraft(null); } catch (e) { onErr(e.message); }
  };
  const hh = (n) => `${n % 12 || 12} ${n < 12 ? "am" : "pm"}`;
  const hourSelect = (key) => (
    <select style={inputStyle} value={v[key] ?? ""} onChange={(e) => save({ [key]: e.target.value === "" ? null : Number(e.target.value) })} aria-label={key === "fromHour" ? "Start hour" : "End hour"}>
      <option value="">any time</option>{[...Array(24).keys()].map((n) => <option key={n} value={n}>{hh(n)}</option>)}
    </select>
  );
  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--line)", fontSize: 13 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <label style={{ fontWeight: 500 }}><input type="checkbox" checked={!!v.enabled} onChange={(e) => save({ enabled: e.target.checked })} /> Keep reading in the background</label>
        <label style={{ color: "var(--muted)" }}>reports filed since <input type="date" style={inputStyle} value={v.since || ""} onChange={(e) => save({ since: e.target.value })} /></label>
        <label style={{ color: "var(--muted)" }}>between {hourSelect("fromHour")} and {hourSelect("toHour")}</label>
        <label style={{ color: "var(--muted)" }}><input type="checkbox" checked={!!v.includeEfiled} onChange={(e) => save({ includeEfiled: e.target.checked })} /> also reports filed online</label>
      </div>
      <div className="tx-note">
        {fmtNum(r.waitingAuto ?? 0)} reports are waiting with these settings: followed candidates and races first (whatever their date), then your own counties, then the rest, newest first.
        {p?.perDay ? <> Pace: about {fmtNum(p.perDay)} reports a day{p.doneAt ? <>, so everything is read <b>{doneBy(p.doneAt)}</b></> : ""}.</> : ""}
        {v.enabled
          ? (r.running ? " Reading now." : r.inHours ? " It starts within ten minutes and resumes by itself after a restart." : " Outside the reading hours now; it starts by itself when they begin.")
          : " Off: reports are only read when you start a batch above."}
        {r.note || r.last?.note ? <> {r.note || r.last.note}</> : null}
      </div>
      {r.asked?.total > 0 && <div className="tx-note">
        Asked for by hand: <b>{fmtNum(r.asked.done)} of {fmtNum(r.asked.total)}</b> read{r.asked.failed ? <>, {fmtNum(r.asked.failed)} could not be read</> : null}{r.asked.waiting ? <>, {fmtNum(r.asked.waiting)} waiting. They go ahead of everything else, and the list is kept through a restart.</> : "."}
      </div>}
      {r.modelDown && <div className="tx-note warn">The reader is waiting on Ollama: {r.modelDown.model ? <><b>{r.modelDown.model}</b> does not load</> : "the model did not answer"} ({r.modelDown.error}). It checks again every 30 minutes, or at once when you change a setting here.</div>}
    </div>
  );
}
// Which Ollama models read the reports. They break when Ollama is updated (December 2026: both
// defaults stopped loading), so the choice is here rather than in a settings file.
function ReaderModels({ r, reload, onErr }) {
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open && !d) getJSON("/api/tn/local/reader/models").then(setD).catch((e) => onErr(e.message)); }, [open, d, onErr]);
  const set = async (patch) => {
    setBusy(true);
    try { await post("/api/tn/local/reader/models", patch); await reload(); } catch (e) { onErr(e.message); } finally { setBusy(false); }
  };
  const m = r.models;
  const pick = (role, { imagesOnly, none }) => {
    const list = (d?.installed || []).filter((x) => !imagesOnly || !x.caps || x.caps.includes("vision"));
    const names = [...new Set([m[role], ...list.map((x) => x.name)].filter(Boolean))];
    return (
      <select style={inputStyle} disabled={busy} value={m[role] || ""} onChange={(e) => set({ [role]: e.target.value })} aria-label={`${role} model`}>
        {none && <option value="">no second reading</option>}
        {names.map((n) => { const x = list.find((y) => y.name === n); return <option key={n} value={n}>{n}{x ? ` · ${x.gb} GB` : " · not installed"}</option>; })}
      </select>
    );
  };
  // one model shared with another program on this machine: nothing to choose here
  if (m.shared) return <div className="tx-note">Every page is read by <b>{m.vision}</b>, the model another program on this machine uses, so the two never compete for memory. If that program switches models, the reader follows. The address is under Admin → One model for everything.</div>;
  if (!open) return <div className="tx-note"><button className="fec-btn ghost sm" onClick={() => setOpen(true)}>Change the reading models</button></div>;
  return (
    <div className="tx-note" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      {!d ? <span className="fec-spin">Asking Ollama</span> : <>
        <label>Scanned pages {pick("vision", { imagesOnly: true })}</label>
        <label>second reading {pick("verify", { imagesOnly: true, none: true })}</label>
        <label>typed pages {pick("text", {})}</label>
        <span>{d.error || "Only models that can read images are offered for scanned pages. The second reading is only useful from a different model."}</span>
      </>}
    </div>
  );
}
const FLAG_TEXT = {
  amount_not_in_text: "amount not found in the page text", name_not_in_text: "name not found in the page text",
  amount_single_reader: "amount read by one reader only", name_single_reader: "name read by one reader only",
  amount_not_confirmed: "second reading did not confirm the amount", name_not_confirmed: "second reading did not confirm the name",
  date_not_confirmed: "second reading did not confirm the date",
  page_total_mismatch: "rows do not add up to the page total", no_page_total_to_check: "no page total to check against",
  no_date: "no date", date_outside_period: "date is outside the reporting period", not_in_portal_data: "not in the county's structured data",
  repeated_in_amended_report: "the same entry is in a later amended report, so this copy is not counted", same_report_on_file_twice: "the same report is on file twice (posted under two links, or uploaded as well), so this copy is not counted", loan_listed_in_earlier_report: "the same loan is listed on an earlier report, so this copy is not counted",
  same_amount_loan_on_earlier_report: "a loan of the same amount is already counted from an earlier report — probably the same loan listed again",
  more_than_report_total: "with these rows the report would come to more than the total it states",
  document_total_mismatch: "report's itemized total does not match", entered_by_hand: "entered by hand",
  counted_in_state_reports: "a state late report: this gift is counted in the candidate’s full state reports, not here", date_not_in_text: "the date given was not found in what was typed, so it was left out",
};
export const flagText = (f) => (f.startsWith("readers_disagree_on_name:") ? `second reading has the name as “${f.split(":").slice(1).join(":")}”`
  : f.startsWith("readers_disagree_on_date:") ? `second reading has the date as ${f.split(":")[1]}` : FLAG_TEXT[f] || f.replace(/_/g, " "));
const SRC = { portal: ["filed online", "var(--olive)"], "pdf-text": ["from PDF text", "var(--muted)"], typed: ["typed by the filer", "var(--muted)"], ocr: ["OCR", "var(--warn)"], manual: ["entered by hand", "var(--brass)"] };
// a report's place: a county, or the state Registry for a state late report
export const placeOf = (county) => (!county || county === "State" ? "filed with the state Registry" : `${county} County`);
// what the filer typed into an online state late report, box by box
export const Typed = ({ t }) => (
  <div>
    <div className="sub" style={{ marginBottom: 6 }}>What the filer typed into the Registry’s form. The reader works from this text.</div>
    {[["contributions", "Direct contributions"], ["inkind", "In-kind contributions"], ["loans", "Loans"], ["expenditures", "Expenditures (not read)"], ["obligations", "Obligations (not read)"]].map(([k, label]) => (
      <div key={k} style={{ marginBottom: 10 }}><div style={{ fontSize: 12, fontWeight: 600 }}>{label}</div>
        <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", margin: "4px 0 0", padding: 10, background: "var(--ink)", border: "1px solid var(--line)", borderRadius: "var(--radius-sm)", fontSize: 12.5, fontFamily: "var(--font-ui)", maxHeight: 260, overflowY: "auto" }}>{t[k] || "(left empty)"}</pre></div>))}
  </div>
);
// counted on two matching readings although the page prints no total to check against
const NoTotalPill = ({ n }) => <span className="tx-pill" style={{ borderColor: "var(--warn)", color: "var(--warn)" }} title="Two readings agree on the name and the amount, but the page has no printed total to check them against.">{n > 1 ? `${n} without a page total` : "no page total"}</span>;
const fmtDay = (t) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
const doneBy = (t) => { const h = (t - Date.now()) / 3_600_000; return h < 1 ? "within the hour" : h < 36 ? `in about ${Math.round(h)} hours` : `about ${fmtDay(t)}`; };
function FollowButton({ on, via, onToggle, children, title }) {
  const [busy, setBusy] = useState(false);
  const click = async () => { setBusy(true); try { await onToggle(!on); } finally { setBusy(false); } };
  return <button className={`fec-btn ${on ? "" : "ghost"} sm`} aria-pressed={!!on} disabled={busy} onClick={click} title={title || "Followed accounts are read first, and you are alerted when they file"}>{on ? "★ " : "☆ "}{children || (on ? "Following" : "Follow")}{via ? ` (${via})` : ""}</button>;
}
// Who is followed, how far their reports are, and when they are done
// Counties that post reports on their own web sites: how far along the listing is, and what is still to be read.
function CountySites({ onErr }) {
  const [d, setD] = useState(null);
  const load = useCallback(() => getJSON("/api/tn/local/sites").then(setD).catch((e) => onErr(e.message)), [onErr]);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  if (!d) return null;
  return (
    <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "12px 16px", alignItems: "center", flexWrap: "wrap" }}>
        <h3 className="tx-h" style={{ margin: 0 }}>Counties that post reports on their own sites</h3>
        <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {d.running && <span className="fec-spin">Looking at {d.current || "the sites"}</span>}
          <button className="fec-btn ghost sm" disabled={d.running} onClick={() => post("/api/tn/local/sites/sync", {}).then(setD).catch((e) => onErr(e.message))} title="Does the next piece of work now instead of waiting for the next turn">Look now</button>
          <button className="fec-btn ghost sm" onClick={() => post("/api/tn/local/sites/auto", { enabled: d.paused }).then(setD).catch((e) => onErr(e.message))}>{d.paused ? "Resume" : "Pause"}</button>
        </span>
      </div>
      <div className="fec-table-wrap">
        <table className="fec-table">
          <thead><tr><th>County</th><th>Where</th><th style={{ textAlign: "right" }}>Listed</th><th style={{ textAlign: "right" }}>Reports found</th><th style={{ textAlign: "right" }}>Read</th><th style={{ textAlign: "right" }}>Waiting for the reader</th><th>Looked at</th></tr></thead>
          <tbody>
            {d.sites.map((s) => (
              <tr key={s.sub}>
                <td><b style={{ fontWeight: 600 }}>{s.county}</b>{s.error && <div style={{ color: "var(--warn)", fontSize: 12 }}>{s.error}</div>}</td>
                <td><a className="fec-extlink" href={s.url} target="_blank" rel="noopener noreferrer">{s.what} ↗</a></td>
                <td style={{ textAlign: "right" }}>{fmtNum(s.partsDone)} of {fmtNum(s.parts)} {s.unit}</td>
                <td style={{ textAlign: "right" }}>{fmtNum(s.reports)}</td>
                <td style={{ textAlign: "right" }}>{fmtNum(s.read)}{s.failed ? <span style={{ color: "var(--warn)" }}> · {s.failed} failed</span> : ""}</td>
                <td style={{ textAlign: "right" }}>{fmtNum(s.waiting)}</td>
                <td className="sub">{s.checkedAt ? timeAgo(s.checkedAt) : "not yet"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="tx-note" style={{ padding: "0 16px 12px" }}>
        These sites are looked at a little at a time, with a pause between requests{d.paused ? " (paused now)" : ""}. Blount keeps one long scan for each candidate; it is cut into reports at each cover page, so a report there is named by the dates it covers. Every report goes through the same reader and review queue.
        {d.notRead.map((n) => <span key={n.county}> <b>{n.county} County is not read:</b> {n.why} <a className="fec-extlink" href={n.url} target="_blank" rel="noopener noreferrer">its page ↗</a></span>)}
      </div>
    </div>
  );
}
function Follows({ p, onChange }) {
  if (!p) return null;
  return (
    <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "12px 16px" }}>
        <h3 className="tx-h" style={{ margin: 0 }}>Followed — read first</h3>
        <div className="tx-note" style={{ marginTop: 4 }}>
          {p.follows.length === 0 ? "Nobody yet. Press ☆ Follow beside a candidate, or choose a county and an office under Candidates and committees and follow the whole race."
            : p.followedWaiting ? <>{fmtNum(p.followedWaiting)} of their reports are still waiting{p.followedDoneAt ? <>, done {doneBy(p.followedDoneAt)}</> : ""}.</> : "All of their reports have been read."}
        </div>
      </div>
      {p.follows.length > 0 && <div className="fec-table-wrap"><table className="fec-table">
        <thead><tr><th>Candidate or race</th><th>County</th><th style={{ textAlign: "right" }}>Reports read</th><th style={{ textAlign: "right" }}>Waiting</th><th>Done</th><th></th></tr></thead>
        <tbody>{p.follows.map((f) => (
          <tr key={f.key}>
            <td><span style={{ fontWeight: 500 }}>{f.name}</span>{f.kind === "race" && <span className="tx-pill" style={{ marginLeft: 6 }}>race · {f.accounts} account{f.accounts === 1 ? "" : "s"}</span>}<div className="sub">{f.kind === "race" ? "" : f.office}{f.kind === "watchlist" ? " · same name as a candidate on your federal or state watchlist" : ""}</div></td>
            <td>{f.county}</td>
            <td style={{ textAlign: "right" }}>{fmtNum(f.read)} of {fmtNum(f.reports)}</td>
            <td style={{ textAlign: "right" }}>{f.waiting ? fmtNum(f.waiting) : ""}</td>
            <td className="sub">{f.waiting ? (f.doneAt ? doneBy(f.doneAt) : "") : "read"}</td>
            <td style={{ textAlign: "right" }}>{f.kind !== "watchlist" && <button className="tx-linkbtn" onClick={() => onChange(f.kind === "race" ? { sub: f.sub, office: f.office, on: false } : { filerId: f.filerId, on: false })}>Unfollow</button>}</td>
          </tr>
        ))}</tbody></table></div>}
    </div>
  );
}
const SrcPill = ({ s }) => <span className="tx-pill" style={{ borderColor: SRC[s]?.[1], color: SRC[s]?.[1] }}>{SRC[s]?.[0] || s}</span>;

// =============================================================================================
//  One document: rows beside the page they were read from
// =============================================================================================
function DocReview({ docId, onClose, onChanged }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [page, setPage] = useState(1);
  const [edit, setEdit] = useState(null); const [busy, setBusy] = useState(false); const [adding, setAdding] = useState(null); const [fig, setFig] = useState(null);
  const load = useCallback(() => getJSON(`/api/tn/local/doc/${docId}`).then((x) => { setD(x); setErr(null); }).catch((e) => setErr(e.message)), [docId]);
  useEffect(() => { setD(null); setPage(1); setEdit(null); load(); }, [docId, load]);
  useEffect(() => { // while the reader is on this document, keep looking
    if (d?.doc.status !== "reading") return undefined;
    const t = setInterval(load, 5000); return () => clearInterval(t);
  }, [d?.doc.status, load]);
  const act = async (fn) => { setBusy(true); try { await fn(); await load(); onChanged?.(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const item = (id, body) => act(() => post(`/api/tn/local/item/${id}`, body));
  if (err && !d) return <div className="tx-panel"><div className="fec-error">{err}</div><button className="fec-btn ghost sm" onClick={onClose}>Close</button></div>;
  if (!d) return <div className="tx-panel"><span className="fec-spin">Loading the document</span></div>;
  const { doc, items } = d;
  const pending = items.filter((i) => i.review === "pending");
  const pages = doc.pages || 1;
  const t = doc.totals;
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>{doc.filer || "Unlisted filer"} <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {doc.state ? doc.type : doc.name || doc.type} · filed {doc.submitted || "—"} · {placeOf(doc.county)}</span></h3>
        <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <a className="fec-extlink" href={`/api/tn/local/doc/${doc.id}/pdf`} target="_blank" rel="noopener noreferrer">Open the PDF ↗</a>
          {doc.status !== "reading" && <button className="fec-btn ghost sm" disabled={busy} onClick={() => act(() => post(`/api/tn/local/doc/${doc.id}/read`))}>{doc.status === "done" ? "Read again" : "Read this report"}</button>}
          <button className="fec-btn ghost sm" onClick={onClose}>Close</button>
        </span>
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      <div className="sub" style={{ marginTop: 6 }}>
        {doc.status === "reading" ? <span className="fec-spin">The reader is working on this report</span>
          : doc.status === "done" ? <>Read {timeAgo(doc.extractedAt)} from {doc.method === "typed" ? "what the filer typed" : doc.method === "text" ? "the PDF’s text" : doc.method === "ocr" ? "a scan (OCR)" : "text and scanned pages"}{doc.method === "typed" ? "" : ` · ${pages} page${pages === 1 ? "" : "s"}`}{doc.periodStart ? ` · covers ${doc.periodStart} to ${doc.periodEnd}` : ""}</>
          : doc.status === "failed" ? <span style={{ color: "var(--warn)" }}>Reading failed: {doc.error}</span>
          : doc.efiled ? "Filed online — the rows below come from the county’s own data. Reading the PDF adds addresses, employers and totals."
          : doc.state ? "Not read yet. The reader works from what the filer typed."
          : "Not read yet. This report exists only as a PDF."}
      </div>
      {t && (
        <div className="tx-kpis">
          <div className="tx-kpi"><span>Balance last report</span><b>{fmtUSD(t.balanceLast)}</b></div>
          <div className="tx-kpi"><span>Receipts</span><b>{fmtUSD(t.receipts)}</b></div>
          <div className="tx-kpi"><span>Disbursements</span><b>{fmtUSD(t.disbursements)}</b></div>
          <div className="tx-kpi"><span>Balance on hand</span><b>{fmtUSD(t.balance)}</b>
            <small style={{ color: t.verified ? "var(--olive)" : "var(--warn)" }}>{t.verified ? (t.repaired ? `figures add up; ${t.repaired.field} taken from the page arithmetic` : "figures add up and were confirmed") : t.adds === false ? "figures do not add up — check the page" : "not confirmed — check the page"}</small></div>
        </div>
      )}
      {t && !t.verified && !fig && (
        <div className="tx-note" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>Compare these four figures with page {t.page || 1}.</span>
          <button className="fec-btn sm" disabled={busy} onClick={() => act(() => post(`/api/tn/local/doc/${doc.id}/totals`, { figures: { balanceLast: t.balanceLast, receipts: t.receipts, disbursements: t.disbursements, balance: t.balance } }))}>They match the page</button>
          <button className="fec-btn ghost sm" onClick={() => { setPage(t.page || 1); setFig({ balanceLast: t.balanceLast ?? "", receipts: t.receipts ?? "", disbursements: t.disbursements ?? "", balance: t.balance ?? "" }); }}>Correct them</button>
        </div>
      )}
      {t?.confirmedBy === "person" && <div className="tx-note">Figures confirmed by you{t.machine ? ` (machine read: receipts ${fmtUSD(t.machine.receipts)}, disbursements ${fmtUSD(t.machine.disbursements)}, balance ${fmtUSD(t.machine.balance)})` : ""}.</div>}
      {fig && (
        <form style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8, alignItems: "end" }} onSubmit={(e) => { e.preventDefault(); act(async () => { await post(`/api/tn/local/doc/${doc.id}/totals`, { figures: fig }); setFig(null); }); }}>
          {[["balanceLast", "Balance last report"], ["receipts", "Receipts"], ["disbursements", "Disbursements"], ["balance", "Balance on hand"]].map(([k, label]) => (
            <label key={k} style={{ fontSize: 11, color: "var(--muted)" }}>{label}<input style={{ ...inputStyle, width: 130, display: "block" }} inputMode="decimal" value={fig[k]} onChange={(e) => setFig({ ...fig, [k]: e.target.value })} /></label>
          ))}
          <button className="fec-btn sm" disabled={busy}>Save figures</button><button type="button" className="fec-btn ghost sm" onClick={() => setFig(null)}>Cancel</button>
        </form>
      )}
      {doc.flags.length > 0 && (
        <div className="tx-note warn">
          <ul style={{ paddingLeft: 18, margin: 0 }}>{doc.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>
          <button className="fec-btn ghost sm" style={{ marginTop: 6 }} disabled={busy} onClick={() => act(() => post(`/api/tn/local/doc/${doc.id}/totals`, { dismissFlags: true }))} title="After you have checked the report against these warnings">I have checked these — clear the warnings</button>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.25fr) minmax(280px, 1fr)", gap: 16, marginTop: 14, alignItems: "start" }} className="lc-split">
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
            <b style={{ fontSize: 13 }}>{fmtNum(items.length)} rows{pending.length ? ` · ${pending.length} to check` : ""}</b>
            <span style={{ display: "flex", gap: 6 }}>
              {pending.length > 0 && <button className="fec-btn ghost sm" disabled={busy} onClick={() => act(() => post(`/api/tn/local/doc/${doc.id}/review`, { action: "approve" }))} title="Only after comparing every flagged row with the page">Approve all {pending.length}</button>}
              <button className="fec-btn ghost sm" onClick={() => setAdding({ kind: "contribution", name: "", amount: "", date: "", page })}>Add a missed row</button>
            </span>
          </div>
          {adding && (
            <form style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }} onSubmit={(e) => { e.preventDefault(); act(async () => { await post(`/api/tn/local/doc/${doc.id}/add`, adding); setAdding(null); }); }}>
              <select style={inputStyle} value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value })} aria-label="Row type"><option value="contribution">Contribution</option><option value="inkind">In-kind</option><option value="loan">Loan</option><option value="expenditure">Expenditure</option></select>
              <input style={{ ...inputStyle, flex: 2 }} placeholder="LAST, FIRST or organization" aria-label="Name" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} required />
              <input style={{ ...inputStyle, width: 130 }} type="date" aria-label="Date" value={adding.date} onChange={(e) => setAdding({ ...adding, date: e.target.value })} />
              <input style={{ ...inputStyle, width: 100 }} inputMode="decimal" placeholder="Amount" aria-label="Amount" value={adding.amount} onChange={(e) => setAdding({ ...adding, amount: e.target.value })} required />
              <button className="fec-btn sm" disabled={busy}>Add row</button><button type="button" className="fec-btn ghost sm" onClick={() => setAdding(null)}>Cancel</button>
            </form>
          )}
          <div className="fec-table-wrap" style={{ maxHeight: 620, overflowY: "auto" }}>
            <table className="fec-table">
              <thead><tr><th>Name</th><th>Date</th><th style={{ textAlign: "right" }}>Amount</th><th>Standing</th></tr></thead>
              <tbody>
                {items.length === 0 && <tr><td colSpan={4} className="sub">No itemized rows{doc.status === "done" ? " were found in this report" : " yet"}.</td></tr>}
                {items.map((it) => (edit?.id === it.id ? (
                  <tr key={it.id}><td colSpan={4}>
                    <form style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 6 }} onSubmit={(e) => { e.preventDefault(); act(async () => { await post(`/api/tn/local/item/${it.id}`, { action: "edit", fields: edit.f }); setEdit(null); }); }}>
                      {[["name", "Name"], ["date", "Date (YYYY-MM-DD)"], ["amount", "Amount"], ["address", "Address"], ["city", "City"], ["state", "State"], ["zip", "ZIP"], ["employer", "Employer"], ["occupation", "Occupation"], ["purpose", "Purpose"]].map(([k, label]) => (
                        <label key={k} style={{ fontSize: 11, color: "var(--muted)", gridColumn: k === "name" ? "span 2" : undefined }}>{label}
                          <input style={{ ...inputStyle, width: "100%", display: "block" }} value={edit.f[k] ?? ""} onChange={(e) => setEdit({ ...edit, f: { ...edit.f, [k]: e.target.value } })} />
                        </label>
                      ))}
                      <span style={{ display: "flex", gap: 6, alignItems: "end" }}><button className="fec-btn sm" disabled={busy}>Save correction</button><button type="button" className="fec-btn ghost sm" onClick={() => setEdit(null)}>Cancel</button></span>
                    </form>
                  </td></tr>
                ) : (
                  <tr key={it.id} style={it.review === "rejected" || it.review === "repeat" ? { opacity: 0.45 } : undefined} onMouseEnter={() => it.page && setPage(it.page)}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{it.name} {it.kind !== "contribution" && <span className="tx-pill">{it.kind === "inkind" ? "in-kind" : it.kind}</span>}</div>
                      <div className="sub">{[[it.address, it.city, it.state, it.zip].filter(Boolean).join(", "), [it.occupation, it.employer].filter(Boolean).join(" · "), it.purpose].filter(Boolean).join(" — ")}</div>
                      {it.flags.length > 0 && (it.review === "pending" || it.review === "repeat") && <div style={{ fontSize: 12, color: "var(--warn)" }}>{it.flags.map(flagText).join("; ")}</div>}
                      {it.original && <div className="sub">machine read: {it.original.name} · {it.original.date || "no date"} · {fmtUSD(it.original.amount)}</div>}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{it.date || "—"}{it.page ? <div className="sub">p. {it.page}</div> : null}</td>
                    <td style={{ textAlign: "right", fontFamily: "var(--font-num)" }}>{new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(it.amount)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <SrcPill s={it.source} /> {it.review === "ok" && it.flags.includes("no_page_total_to_check") && <NoTotalPill n={1} />}
                      {it.source !== "portal" && (
                        <div style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" }}>
                          {it.review === "pending" && <button className="fec-btn sm" disabled={busy} onClick={() => item(it.id, { action: "approve" })}>Correct</button>}
                          {it.review !== "rejected" && <button className="fec-btn ghost sm" disabled={busy} onClick={() => setEdit({ id: it.id, f: Object.fromEntries(["name", "date", "amount", "address", "city", "state", "zip", "employer", "occupation", "purpose"].map((k) => [k, it[k] ?? ""])) })}>Fix</button>}
                          {it.review !== "rejected" ? <button className="fec-btn ghost sm" disabled={busy} onClick={() => item(it.id, { action: "reject" })}>Not a row</button>
                            : <button className="fec-btn ghost sm" disabled={busy} onClick={() => item(it.id, { action: "reopen" })}>Restore</button>}
                          {it.review !== "pending" && it.review !== "rejected" && <span className="sub" style={{ alignSelf: "center" }}>{it.review === "repeat" ? "listed in another report — counted once" : it.review === "ok" ? (it.flags.includes("no_page_total_to_check") ? "two readings agree" : "passed every check") : it.review === "edited" ? "corrected by you" : "confirmed by you"}</span>}
                        </div>
                      )}
                    </td>
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
        </div>
        <div style={{ minWidth: 0, position: "sticky", top: 70 }}>
          {d.typed ? <Typed t={d.typed} /> : <>
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
            <button className="fec-btn ghost sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</button>
            <span className="sub">Page {page} of {pages}</span>
            <button className="fec-btn ghost sm" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page">›</button>
            <span className="sub">Point at a row to see its page.</span>
          </div>
          <a href={`/api/tn/local/doc/${doc.id}/pdf#page=${page}`} target="_blank" rel="noopener noreferrer">
            <img key={page} src={`/api/tn/local/doc/${doc.id}/page/${page}`} alt={`Page ${page} of the filed report`} style={{ width: "100%", border: "1px solid var(--line)", background: "#fff", display: "block" }} />
          </a></>}
        </div>
      </div>
    </div>
  );
}

// =============================================================================================
//  One filer
// =============================================================================================
function FilerPage({ id, onClose, onOpenDoc, onFollow, refreshKey }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState(null); const [cycle] = useCycle();
  const load = useCallback(() => getJSON(`/api/tn/local/filer/${id}?cycle=${cycle}`).then(setD).catch((e) => setErr(e.message)), [id, cycle]);
  useEffect(() => { setD(null); setErr(null); setMsg(null); load(); }, [id, load, refreshKey]);
  if (err) return <div className="tx-panel"><div className="fec-error">{err}</div></div>;
  if (!d) return <div className="tx-panel"><span className="fec-spin">Loading</span></div>;
  const { filer, totals, coverage, docs, donors, payees } = d;
  const follow = async (body) => { try { await post("/api/tn/local/follow", body); await load(); onFollow?.(); } catch (e) { setMsg(e.message); } };
  const readAll = async () => { try { const r = await post("/api/tn/local/reader/start", { filerId: filer.id, limit: 200 }); setMsg(r.running ? "The reader is busy with another job." : "Reading this filer’s reports — rows appear as each one finishes."); } catch (e) { setMsg(e.message); } };
  return (
    <>
      <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>{filer.name} <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {filer.office || "office not listed"} · {filer.county} County · {filer.status || ""}</span></h3>
          <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {filer.url && <a className="fec-extlink" href={filer.url} target="_blank" rel="noopener noreferrer">{filer.site ? "County’s own site ↗" : "County portal ↗"}</a>}
            <FollowButton on={d.follow.filer} onToggle={(on) => follow({ filerId: filer.id, on })} />
            {filer.office && <FollowButton on={d.follow.race} onToggle={(on) => follow({ sub: filer.sub, office: filer.office, on })} title={`Every account for ${filer.office} in ${filer.county} County`}>{d.follow.race ? "Following this race" : "Follow this race"}</FollowButton>}
            <button className="fec-btn ghost sm" onClick={onClose}>Close</button>
          </span>
        </div>
        <div style={{ marginTop: 10 }}><Period cycle={d.period?.cycle ?? cycle} note={d.cycles?.length ? `this account has rows in ${d.cycles.map((c) => `${c - 1}–${c}`).join(", ")}` : ""} /></div>
        <div className="tx-kpis">
          {d.roll && (d.roll.reportedIn != null || d.roll.reportedOut != null) && <div className="tx-kpi" title="Total receipts and disbursements as the account’s own reports state them, for the reports that have been read"><span>Reports say</span><b>{fmtUSD(d.roll.reportedIn ?? 0)}</b><small>raised · {fmtUSD(d.roll.reportedOut ?? 0)} spent · {fmtNum(d.roll.reports)} of {fmtNum(d.roll.listed)} reports read</small></div>}
          <div className="tx-kpi"><span>Itemized contributions</span><b>{fmtUSD(totals.raised)}</b><small>{fmtNum(donors.length)} donors</small></div>
          <div className="tx-kpi"><span>Itemized spending</span><b>{fmtUSD(totals.spent)}</b><small>{fmtNum(payees.length)} payees</small></div>
          <div className="tx-kpi"><span>Loans</span><b>{fmtUSD(totals.loans)}</b></div>
          <div className="tx-kpi"><span>Waiting for review</span><b>{fmtNum(totals.pending)}</b><small>{totals.pending ? `${fmtUSD(totals.pendingAmt)} not counted yet` : "nothing held back"}{totals.repeats ? ` · ${fmtNum(totals.repeats)} repeated entries (${fmtUSD(totals.repeatAmt)}) counted once` : ""}</small></div>
        </div>
        <div className="tx-note" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span>{coverage.reports} financial report{coverage.reports === 1 ? "" : "s"}: {coverage.structured} filed online, {coverage.read} read from the PDF, <b style={{ color: coverage.unread ? "var(--warn)" : undefined }}>{coverage.unread} PDF-only report{coverage.unread === 1 ? "" : "s"} not read yet</b>.</span>
          {coverage.unread + coverage.structured - coverage.read > 0 && <button className="fec-btn ghost sm" onClick={readAll}>Read this filer’s reports</button>}
          {msg && <span>{msg}</span>}
        </div>
        <div className="tx-note">Totals count only itemized rows that came from the county’s data, passed every check, or were confirmed by you.{totals.noTotal > 0 ? ` ${fmtNum(totals.noTotal)} of them (${fmtUSD(totals.noTotalAmt)}) are counted on two matching readings; their pages print no total to check against.` : ""} Unitemized small gifts are in each report’s receipts figure, not here.</div>
      </div>
      <div className="tx-cols">
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "12px 16px 0" }}>
            <h3 className="tx-h" style={{ margin: 0 }}>Donors</h3>
            {donors.length > 0 && <button className="tx-linkbtn" onClick={() => downloadCSV(`${filer.name}-local-donors.csv`, ["Donor", "Total", "Gifts", "First", "Last", "City", "State", "ZIP", "Employer", "Occupation", "Machine-read rows"], donors.map((x) => [x.name, x.total, x.n, x.first, x.last, x.city, x.state, x.zip, x.employer, x.occupation, x.machine]))}>CSV</button>}
          </div>
          <div className="fec-table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}>
            <table className="fec-table"><tbody>
              {donors.length === 0 && <tr><td className="sub">No itemized contributions on file yet.</td></tr>}
              {donors.map((x) => <tr key={x.norm}><td><div>{x.name} {x.machine > 0 && <span className="tx-pill" title="At least one of these rows was read from a PDF by machine">machine-read</span>} {x.noTotal > 0 && <NoTotalPill n={x.noTotal} />}</div><div className="sub">{[[x.city, x.state].filter(Boolean).join(", "), x.employer].filter(Boolean).join(" · ")}</div></td>
                <td className="sub" style={{ whiteSpace: "nowrap" }}>{x.n} gift{x.n === 1 ? "" : "s"}<br />{x.last}</td><td style={{ textAlign: "right", fontFamily: "var(--font-num)", color: "var(--brass)" }}>{fmtUSD(x.total)}</td></tr>)}
            </tbody></table>
          </div>
        </div>
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Where the money went</h3>
          <div className="fec-table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}>
            <table className="fec-table"><tbody>
              {payees.length === 0 && <tr><td className="sub">No itemized spending on file yet.</td></tr>}
              {payees.map((x, i) => <tr key={i}><td>{x.name}{x.purpose && <div className="sub">{x.purpose}</div>}</td><td className="sub">{x.n}×</td><td style={{ textAlign: "right", fontFamily: "var(--font-num)" }}>{fmtUSD(x.total)}</td></tr>)}
            </tbody></table>
          </div>
        </div>
      </div>
      <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
        <h3 className="tx-h" style={{ padding: "12px 16px 0" }}>Filings</h3>
        <div className="fec-table-wrap">
          <table className="fec-table">
            <thead><tr><th>Filed</th><th>Document</th><th>Data</th><th style={{ textAlign: "right" }}>Receipts</th><th style={{ textAlign: "right" }}>Spent</th><th style={{ textAlign: "right" }}>Balance</th></tr></thead>
            <tbody>{docs.map((x) => (
              <tr key={x.id}>
                <td style={{ whiteSpace: "nowrap" }}>{x.submitted || "—"}</td>
                <td><button className="tx-linkbtn" onClick={() => onOpenDoc(x.id)}>{x.name || x.type}</button><div className="sub">{x.type}</div></td>
                <td>{x.kind !== "cfd" && x.kind !== "interim" ? <span className="sub">not a financial report</span>
                  : <>{x.efiled ? <SrcPill s="portal" /> : x.status === "done" ? <SrcPill s={x.method === "text" ? "pdf-text" : "ocr"} /> : x.status === "reading" ? <span className="fec-spin">reading</span> : x.status === "failed" ? <span style={{ color: "var(--warn)" }} title={x.error}>read failed</span> : <span className="tx-pill" style={{ color: "var(--warn)", borderColor: "var(--warn)" }}>PDF only, not read</span>}
                    <span className="sub"> {x.items ? `${x.items} rows` : ""}{x.pending ? ` · ${x.pending} to check` : ""}</span></>}</td>
                <td style={{ textAlign: "right", fontFamily: "var(--font-num)" }}>{x.totals ? fmtUSD(x.totals.receipts) : ""}</td>
                <td style={{ textAlign: "right", fontFamily: "var(--font-num)" }}>{x.totals ? fmtUSD(x.totals.disbursements) : ""}</td>
                <td style={{ textAlign: "right", fontFamily: "var(--font-num)" }}>{x.totals ? <span title={x.totals.verified ? "figures add up and were confirmed" : "not confirmed — open the report"} style={x.totals.verified ? undefined : { color: "var(--warn)" }}>{fmtUSD(x.totals.balance)}{x.totals.verified ? "" : " ?"}</span> : ""}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
    </>
  );
}

// =============================================================================================
//  Section
// =============================================================================================
export default function Local({ seed }) {
  const moved = useRef(false); // the reader has opened an account here, so closing it changes the address too
  const [view, setView] = useState("filers"); const [cycle] = useCycle();
  const [src, setSrc] = useState(null); const [err, setErr] = useState(null);
  const [sub, setSub] = useState(""); const [q, setQ] = useState(""); const [office, setOffice] = useState(""); const [active, setActive] = useState(false); const [mine, setMine] = useState(false);
  const [list, setList] = useState(null); const [filerId, setFilerId] = useState(null); const [docId, setDocId] = useState(null);
  const [sq, setSq] = useState(""); const [skind, setSkind] = useState("in"); const [found, setFound] = useState(null);
  const [queue, setQueue] = useState(null); const [tick, setTick] = useState(0); const [limit, setLimit] = useState(25);
  const first = useRef(true);
  useEffect(() => { if (filerId) moved.current = true; if (moved.current) go({ view: "tennessee", sub: "local", filer: filerId }); }, [filerId]);
  const [up, setUp] = useState({ county: "", filer: "", office: "", name: "", filed: "" }); const [upMsg, setUpMsg] = useState(null); const fileRef = useRef(null);
  useEffect(() => { if (seed?.filerId) { setSub(""); setOffice(""); setQ(""); setDocId(null); setView("filers"); setFilerId(seed.filerId); } else if (seed?.donor) { setSub(""); setDocId(null); setSkind("in"); setSq(seed.donor); setView("search"); first.current = false; } else if (seed?.upload) { setDocId(null); setFilerId(null); setSub(""); setView("sources"); setUp((u) => ({ ...u, county: seed.upload })); setUpMsg(`Reports that came back from ${seed.upload} County go in the form below: one PDF at a time, with the candidate or committee it belongs to.`); } else if (seed?.plain) { setDocId(null); setFilerId(null); setView("filers"); } }, [seed?.filerId, seed?.donor, seed?.upload, seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const upload = async (e) => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) { setUpMsg("Choose a PDF first."); return; }
    setUpMsg("Uploading…");
    try {
      const res = await fetch(`/api/tn/local/upload?${new URLSearchParams(up)}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: file });
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error?.message || "Upload failed.");
      setUpMsg(d.duplicate ? "That file was already uploaded." : d.reading ? "Uploaded. The reader takes it next." : "Uploaded. The reader is busy; open the report and press “Read this report” when it is free.");
      fileRef.current.value = ""; await loadSrc(); setTick((n) => n + 1); setDocId(d.docId);
    } catch (x) { setUpMsg(x.message); }
  };
  const loadSrc = useCallback(() => getJSON("/api/tn/local/sources").then((x) => { setSrc(x); return x; }).catch((e) => setErr(e.message)), []);
  useEffect(() => {
    loadSrc().then((x) => {
      if (!x || !first.current) return; first.current = false;
      if (!x.sync.at && !x.sync.running) post("/api/tn/local/sync").then(loadSrc).catch(() => {}); // first visit: fetch every county once
    });
  }, [loadSrc]);
  // The counties picked on the Tennessee map. One county whose reports are on file opens its own list (with
  // its offices and races to follow); several, or a county with nothing on file, narrow the list of every county.
  const [place, setPlace] = usePlace(), placeKey = place.join("|");
  useEffect(() => {
    if (!src) return;
    const one = place.length === 1 ? src.sources.find((s) => s.county === place[0] && !s.uploads)?.sub || "" : "";
    setSub((cur) => (cur === "uploads" && !place.length ? cur : one)); setOffice("");
  }, [placeKey, src?.sources.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const narrowed = !sub && place.length > 0 ? { counties: placeParam(place) } : {};
  const [followTick, setFollowTick] = useState(0);
  const followed = () => { setFollowTick((n) => n + 1); loadSrc(); };
  const follow = async (body) => { try { await post("/api/tn/local/follow", body); setTick((n) => n + 1); followed(); } catch (e) { setErr(e.message); } };
  const busy = src?.sync.running || src?.reader.running;
  useEffect(() => { if (!busy) return undefined; const t = setInterval(() => { loadSrc(); setTick((n) => n + 1); }, 4000); return () => clearInterval(t); }, [busy, loadSrc]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => { getJSON(`/api/tn/local/filers?${new URLSearchParams({ sub, q, office, cycle, ...narrowed, ...(active ? { active: "1" } : {}), ...(mine ? { followed: "1" } : {}) })}`).then((x) => live && setList(x)).catch((e) => live && setErr(e.message)); }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [sub, q, office, active, mine, cycle, placeKey, followTick, src?.sync.at, src?.sync.running]);
  useEffect(() => { if (view !== "review") return; getJSON(`/api/tn/local/review?${new URLSearchParams(sub ? { sub } : {})}`).then(setQueue).catch((e) => setErr(e.message)); }, [view, sub, tick]);
  useEffect(() => {
    if (sq.trim().length < 2) { setFound(null); return undefined; }
    let live = true;
    const t = setTimeout(() => getJSON(`/api/tn/local/search?${new URLSearchParams({ q: sq, kind: skind === "out" ? "out" : "", cycle, ...(sub ? { sub } : narrowed) })}`).then((x) => live && setFound(x)).catch((e) => live && setErr(e.message)), 250);
    return () => { live = false; clearTimeout(t); };
  }, [sq, skind, sub, cycle, placeKey]);
  const openDoc = (id) => { setDocId(id); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const pendingAll = src ? src.sources.reduce((a, s) => a + (s.reviewDocs || 0), 0) : 0;
  const county = src?.sources.find((s) => s.sub === sub);
  const startReader = async (body) => { try { await post("/api/tn/local/reader/start", body); await loadSrc(); } catch (e) { setErr(e.message); } };
  const r = src?.reader;

  return (
    <>
      <p className="tx-lede">
        County and city offices — mayors, commissioners, sheriffs, school boards, judges. Local candidates file with their county election commission, and <b>{src ? src.sources.filter((s) => !s.uploads).length : "fourteen"} Tennessee counties publish those filings online</b>.
        Reports filed electronically arrive as data; paper reports are scanned PDFs that are read here by machine, with anything uncertain <b>held for you to check</b>.
      </p>
      <div className="tx-panel">
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <select style={inputStyle} value={sub} onChange={(e) => { const v = e.target.value, s = src?.sources.find((x) => x.sub === v); setOffice(""); setFilerId(null); if (s && !s.uploads) setPlace([s.county]); else { setPlace([]); setSub(v); } }} aria-label="County">
            <option value="">{place.length > 0 ? `${placeText(place)}${place.length === 1 ? ": nothing on file" : ""}` : "All counties"}</option>
            {src?.sources.filter((s) => !s.uploads || s.filers > 0).map((s) => <option key={s.sub} value={s.sub}>{s.uploads ? "Uploaded by you" : `${s.county} County`}{s.filers ? ` — ${fmtNum(s.filers)} filers` : ""}</option>)}
          </select>
          <div className="tx-subnav" role="tablist" aria-label="Local views" style={{ display: "inline-flex", margin: 0 }}>
            {[["filers", "Candidates and committees"], ["search", "Find a donor or payee"], ["review", `Review${pendingAll ? ` (${fmtNum(pendingAll)})` : ""}`], ["sources", "Counties and reader"]].map(([id, label]) => (
              <button key={id} role="tab" aria-selected={view === id} onClick={() => { setView(id); setDocId(null); }}>{label}</button>
            ))}
          </div>
          {src?.sync.running && <span className="fec-spin">Fetching {src.sync.current || "counties"} ({src.sync.done}/{src.sync.total})</span>}
          {r?.running && <span className="fec-spin">Reading reports ({r.done}/{r.total})</span>}
        </div>
        {county && view !== "sources" && <div className="tx-note">{county.county} County: {fmtNum(county.docs)} documents, {fmtNum(county.contribs)} itemized contributions and {fmtNum(county.dists)} expenditures filed online; {fmtNum(Math.max(0, county.paper - county.read))} PDF-only reports not read yet{county.syncedAt ? ` · fetched ${timeAgo(county.syncedAt)}` : ""}.</div>}
      </div>
      {err && <div className="fec-error" role="alert">{err} <button className="tx-linkbtn" onClick={() => setErr(null)}>dismiss</button></div>}
      {docId && <DocReview docId={docId} onClose={() => setDocId(null)} onChanged={() => { setTick((n) => n + 1); loadSrc(); }} />}

      {view === "filers" && !docId && (
        <>
          {filerId && <FilerPage id={filerId} onClose={() => setFilerId(null)} onOpenDoc={openDoc} onFollow={followed} refreshKey={tick} />}
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ display: "flex", gap: 10, padding: "12px 16px", flexWrap: "wrap", alignItems: "center" }}>
              <input style={{ ...inputStyle, flex: 1, minWidth: 220, maxWidth: 420 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or office — e.g. sheriff, Jonesborough" aria-label="Search local filers" />
              {list?.offices?.length > 0 && <select style={{ ...inputStyle, maxWidth: 260 }} value={office} onChange={(e) => setOffice(e.target.value)} aria-label="Office"><option value="">Every office</option>{list.offices.map((o) => <option key={o.office} value={o.office}>{o.followed ? "★ " : ""}{o.office} ({o.n})</option>)}</select>}
              {sub && office && (() => { const on = !!list?.offices?.find((o) => o.office === office)?.followed; return <FollowButton on={on} onToggle={(v) => follow({ sub, office, on: v })} title={`Every account for ${office} in this county`}>{on ? "Following this race" : "Follow this race"}</FollowButton>; })()}
              {(list?.following > 0 || mine) && <label style={{ fontSize: 13, color: "var(--muted)", display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={mine} onChange={(e) => { setMine(e.target.checked); if (e.target.checked) { setSub(""); setOffice(""); } }} /> Followed only ({list?.following ?? 0})</label>}
              <label style={{ fontSize: 13, color: "var(--muted)", display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active accounts only</label>
              {list && <span className="sub">{fmtNum(list.total)} filer{list.total === 1 ? "" : "s"}{list.total > list.filers.length ? ` · showing ${list.filers.length}` : ""}</span>}
              {list && <Period cycle={list.period?.cycle ?? cycle} note="raised and spent" />}
            </div>
            <div className="fec-table-wrap" style={{ maxHeight: 640, overflowY: "auto" }}>
              <table className="fec-table">
                <thead><tr><th aria-label="Follow"></th><th>Candidate or committee</th><th>Office</th><th>Latest filing</th><th style={{ textAlign: "right" }}>Itemized raised</th><th style={{ textAlign: "right" }}>Itemized spent</th></tr></thead>
                <tbody>
                  {!list && <tr><td colSpan={6}><span className="fec-spin">Loading</span></td></tr>}
                  {list?.filers.length === 0 && <tr><td colSpan={6} className="sub">{src?.sync.running ? "Still fetching the counties." : place.length > 0 && !sub && !q ? `No campaign account is on file for ${placeText(place)}.` : "No filers match."}</td></tr>}
                  {list?.filers.map((f) => (
                    <tr key={f.id}>
                      <td style={{ width: 28, paddingRight: 0 }}><button className="tx-linkbtn" style={{ fontSize: 16, lineHeight: 1, textDecoration: "none", color: f.followed ? "var(--brass)" : "var(--muted)" }} aria-pressed={f.followed === "filer"}
                        aria-label={f.followed === "filer" ? `Unfollow ${f.name}` : `Follow ${f.name}`} title={f.followed === "race" ? "Followed through the race" : f.followed === "watchlist" ? "Same name as a candidate on your federal or state watchlist" : f.followed ? "Following: read first" : "Follow: read first, alert on new filings"}
                        onClick={() => follow({ filerId: f.id, on: f.followed !== "filer" })}>{f.followed ? "★" : "☆"}</button></td>
                      <td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 500 }} onClick={() => { setFilerId(f.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{f.name}</button>
                        <div className="sub">{!sub && `${f.county} County · `}{f.status}{f.pending ? <span style={{ color: "var(--warn)" }}> · {f.pending} row{f.pending === 1 ? "" : "s"} to check</span> : ""}</div></td>
                      <td>{f.office}</td>
                      <td style={{ whiteSpace: "nowrap" }}>{f.latest || "—"}<div className="sub">{f.docs} document{f.docs === 1 ? "" : "s"}</div></td>
                      <td style={{ textAlign: "right", fontFamily: "var(--font-num)", color: "var(--brass)" }}>{f.raised ? fmtUSD(f.raised) : ""}</td>
                      <td style={{ textAlign: "right", fontFamily: "var(--font-num)" }}>{f.spent ? fmtUSD(f.spent) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {view === "search" && !docId && (
        <div className="tx-panel">
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <input style={{ ...inputStyle, flex: 1, minWidth: 240, maxWidth: 460 }} value={sq} onChange={(e) => setSq(e.target.value)} placeholder={skind === "out" ? "Who was paid — a vendor or person" : "Who gave — a person, business or PAC"} aria-label="Search local contributions and spending" />
            <div className="tx-seg" role="group" aria-label="Direction">
              <button aria-pressed={skind === "in"} onClick={() => setSkind("in")}>Money in</button>
              <button aria-pressed={skind === "out"} onClick={() => setSkind("out")}>Money out</button>
            </div>
            {found && <span className="sub">{fmtNum(found.total)} rows · {fmtUSD(found.amount)}{found.total > found.rows.length ? ` · largest ${found.rows.length} shown` : ""}</span>}
            {found && <Period cycle={found.period?.cycle ?? cycle} />}
            {found?.rows.length > 0 && <button className="tx-linkbtn" onClick={() => downloadCSV(`local-${skind}-${sq}.csv`, ["Name", "Type", "Date", "Amount", "To / from", "Office", "County", "City", "State", "Employer", "Source"], found.rows.map((x) => [x.name, x.kind, x.date, x.amount, x.recipient, x.office, x.county, x.city, x.state, x.employer, x.source]))}>CSV</button>}
          </div>
          <div className="tx-note">Searches itemized rows across {sub ? "the selected county" : place.length ? placeText(place) : "every county"}. Paper reports only show up here once they have been read; rows waiting for review are left out.</div>
          {found && (
            <div className="fec-table-wrap" style={{ marginTop: 10, maxHeight: 640, overflowY: "auto" }}>
              <table className="fec-table">
                <thead><tr><th>{skind === "out" ? "Paid to" : "From"}</th><th>{skind === "out" ? "Paid by" : "To"}</th><th>Date</th><th style={{ textAlign: "right" }}>Amount</th><th>Source</th></tr></thead>
                <tbody>
                  {found.rows.length === 0 && <tr><td colSpan={5} className="sub">Nothing matches.</td></tr>}
                  {found.rows.map((x) => (
                    <tr key={x.id}>
                      <td>{x.name}{x.kind !== "contribution" && x.kind !== "expenditure" && <span className="tx-pill" style={{ marginLeft: 6 }}>{x.kind === "inkind" ? "in-kind" : x.kind}</span>}<div className="sub">{[[x.city, x.state].filter(Boolean).join(", "), x.employer].filter(Boolean).join(" · ")}</div></td>
                      <td>{x.filerId ? <button className="tx-linkbtn" onClick={() => { setFilerId(x.filerId); setView("filers"); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{x.recipient}</button> : x.recipient}<div className="sub">{x.office} · {x.county} County</div></td>
                      <td style={{ whiteSpace: "nowrap" }}>{x.date || "—"}</td>
                      <td style={{ textAlign: "right", fontFamily: "var(--font-num)", color: "var(--brass)" }}>{fmtUSD(x.amount)}</td>
                      <td><button className="tx-linkbtn" onClick={() => openDoc(x.docId)} title="Open the report this row came from"><SrcPill s={x.source} /></button>{x.noTotal ? <> <NoTotalPill n={1} /></> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {view === "review" && !docId && (
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ padding: "12px 16px" }}>
            <h3 className="tx-h" style={{ margin: 0 }}>Waiting for a person</h3>
            <div className="tx-note" style={{ marginTop: 4 }}>
              {queue ? <>{fmtNum(queue.docCount)} report{queue.docCount === 1 ? "" : "s"} to look at; {fmtNum(queue.total)} row{queue.total === 1 ? "" : "s"} worth {fmtUSD(queue.amount)} {queue.total === 1 ? "is" : "are"} held out of every total.</> : "Loading."} A report lands here when the readers disagreed, a name or amount could not be confirmed a second way, or the form’s own totals did not add up — for its rows or for its receipts and balance figures. Open one to compare with the page.
            </div>
          </div>
          <div className="fec-table-wrap" style={{ maxHeight: 640, overflowY: "auto" }}>
            <table className="fec-table">
              <thead><tr><th>Report</th><th>Filer</th><th>Read from</th><th style={{ textAlign: "right" }}>Rows to check</th><th style={{ textAlign: "right" }}>Amount held</th></tr></thead>
              <tbody>
                {queue?.docs.length === 0 && <tr><td colSpan={5} className="sub">Nothing is waiting. Reports that have not been read yet are listed under Counties and reader.</td></tr>}
                {queue?.docs.map((x) => (
                  <tr key={x.id}>
                    <td><button className="tx-linkbtn" style={{ fontWeight: 500 }} onClick={() => openDoc(x.id)}>{x.name || "Report"}</button><div className="sub">filed {x.submitted || "—"}{x.flags.length ? ` · ${x.flags.length} document-level warning${x.flags.length === 1 ? "" : "s"}` : ""}</div></td>
                    <td>{x.filer}<div className="sub">{x.office} · {placeOf(x.county)}</div></td>
                    <td><SrcPill s={x.method === "typed" ? "typed" : x.method === "text" ? "pdf-text" : "ocr"} /></td>
                    <td style={{ textAlign: "right" }}>{x.pending || ""}{x.figures === "check" && <div className="sub">report figures</div>}{!x.pending && x.figures !== "check" && x.flags.length > 0 && <div className="sub">warnings</div>}</td>
                    <td style={{ textAlign: "right", fontFamily: "var(--font-num)" }}>{x.amount ? fmtUSD(x.amount) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {view === "sources" && !docId && src && (
        <>
          <div className="tx-panel">
            <h3>Reading PDF reports</h3>
            {!r.tools.pdftotext ? <div className="tx-note warn">The PDF tools are missing from this build, so reports cannot be read.</div> : (
              <>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  {r.running ? <>
                    <span className="fec-spin">{r.done} of {r.total} read{r.current ? ` · now: ${r.current.name || "report"}` : ""}</span>
                    <button className="fec-btn ghost sm" onClick={() => post("/api/tn/local/reader/stop").then(loadSrc)} title="Also switches background reading off">Stop after this report</button>
                  </> : <>
                    <label style={{ fontSize: 13, color: "var(--muted)" }}>Read the next <select style={inputStyle} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>{[10, 25, 100, 500, 5000].map((n) => <option key={n} value={n}>{n === 5000 ? "all" : n}</option>)}</select> reports in</label>
                    <button className="fec-btn" onClick={() => startReader({ subs: sub ? [sub] : src.home, limit, includeEfiled: false })}>{sub ? `${county?.county} County` : `my counties (${src.home.length})`} — PDF-only reports</button>
                    <button className="fec-btn ghost" onClick={() => startReader({ subs: sub ? [sub] : src.home, limit, includeEfiled: true })} title="Also reads the PDFs of reports filed online, which adds addresses, employers and report totals">include reports filed online</button>
                  </>}
                </div>
                <div className="tx-note">
                  Reports that exist only as a PDF (paper filings, and online filings the county’s search does not itemize) come first, newest first. A scanned page takes from a quarter of a minute to a minute on this machine: it is read by <b>{r.models.vision}</b>, {r.models.shared ? <>then read again by the same model from a sharper picture (one model is shared with another program, and two do not fit in memory)</> : <>read again by <b>{r.models.verify || "no second model"}</b></>}, and printed text is cross-checked with Tesseract{r.tools.tesseract ? "" : " (not installed)"}. A row on a scanned page is counted only when the second reading agrees on its amount, name and date, or when Tesseract finds the amount and name in the printed text; the rest wait in the review queue.
                  Pages with a text layer take seconds ({r.models.text}). A batch started here stops if the app is restarted; background reading (below) resumes by itself.
                  {r.last && !r.running && <> Last run: {r.last.done} of {r.last.total} in {Math.round(r.last.seconds / 60)} min{r.last.stopped ? " (stopped)" : ""}.</>}
                </div>
                <ReaderModels r={r} reload={loadSrc} onErr={setErr} />
                {r.errors.length > 0 && <ul className="tx-note warn" style={{ paddingLeft: 18 }}>{r.errors.slice(-5).map((e, i) => <li key={i}>{e}</li>)}</ul>}
                <AutoReader r={r} p={src.progress} reload={loadSrc} onErr={setErr} />
              </>
            )}
          </div>
          <Follows p={src.progress} onChange={follow} />
          <div className="tx-panel">
            <h3>A report from a county that is not online</h3>
            <form onSubmit={upload} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
              {[["county", "County", 130, true], ["filer", "Candidate or committee (LAST, FIRST)", 240, true], ["office", "Office", 170, false], ["name", "Report (e.g. Pre-General 2026)", 200, false]].map(([k, label, w, req]) => (
                <label key={k} style={{ fontSize: 11, color: "var(--muted)" }}>{label}<input style={{ ...inputStyle, width: w, display: "block" }} value={up[k]} required={req} onChange={(e) => setUp({ ...up, [k]: e.target.value })} /></label>
              ))}
              <label style={{ fontSize: 11, color: "var(--muted)" }}>Date filed<input type="date" style={{ ...inputStyle, display: "block" }} value={up.filed} onChange={(e) => setUp({ ...up, filed: e.target.value })} /></label>
              <label style={{ fontSize: 11, color: "var(--muted)" }}>PDF<input ref={fileRef} type="file" accept="application/pdf" style={{ display: "block", fontSize: 13, color: "var(--bone)" }} /></label>
              <button className="fec-btn">Upload and read</button>
            </form>
            <div className="tx-note">For reports you get from an election commission by records request. The file stays on this machine and goes through the same reader and review queue. {upMsg && <b>{upMsg}</b>}</div>
          </div>
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "12px 16px", alignItems: "center", flexWrap: "wrap" }}>
              <h3 className="tx-h" style={{ margin: 0 }}>Counties that publish online</h3>
              <span style={{ display: "flex", gap: 8 }}>
                <button className="fec-btn ghost sm" disabled={src.sync.running} onClick={() => post("/api/tn/local/sync").then(loadSrc)}>Fetch all again</button>
                <button className="fec-btn ghost sm" onClick={() => post("/api/tn/local/discover").then((x) => { setErr(x.found.length ? null : "No new county portals found."); loadSrc(); }).catch((e) => setErr(e.message))} title="Checks all 95 counties for a portal that was not there before">Look for new counties</button>
              </span>
            </div>
            <div className="fec-table-wrap">
              <table className="fec-table">
                <thead><tr><th>Mine</th><th>County</th><th style={{ textAlign: "right" }}>Filers</th><th style={{ textAlign: "right" }}>Documents</th><th style={{ textAlign: "right" }}>Contributions online</th><th style={{ textAlign: "right" }}>PDF-only reports</th><th style={{ textAlign: "right" }}>Read</th><th style={{ textAlign: "right" }}>To review</th><th>Fetched</th></tr></thead>
                <tbody>{src.sources.map((s) => (
                  <tr key={s.sub}>
                    <td>{!s.uploads && <input type="checkbox" aria-label={`Watch ${s.county} County`} checked={src.home.includes(s.sub)} onChange={(e) => post("/api/tn/local/home", { subs: e.target.checked ? [...src.home, s.sub] : src.home.filter((x) => x !== s.sub) }).then(loadSrc)} />}</td>
                    <td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 500 }} onClick={() => { if (s.uploads) { setPlace([]); setSub(s.sub); } else setPlace([s.county]); setView("filers"); }}>{s.uploads ? "Uploaded by you" : s.county}</button> {s.url && <a className="fec-extlink" href={s.url} target="_blank" rel="noopener noreferrer">{s.site ? "county site ↗" : "portal ↗"}</a>}{s.error && <div style={{ color: "var(--warn)", fontSize: 12 }}>{s.error}</div>}</td>
                    <td style={{ textAlign: "right" }}>{fmtNum(s.filers)}</td><td style={{ textAlign: "right" }}>{fmtNum(s.docs)}</td><td style={{ textAlign: "right" }}>{fmtNum(s.contribs)}</td>
                    <td style={{ textAlign: "right" }}>{fmtNum(s.paper)}</td><td style={{ textAlign: "right" }}>{fmtNum(src.progress?.subs[s.sub]?.read ?? s.read)}{s.paper > 0 && src.progress?.subs[s.sub]?.waiting > 0 ? <div className="sub">{Math.floor((src.progress.subs[s.sub].read / src.progress.subs[s.sub].paper) * 100)}%{src.progress.subs[s.sub].doneAt ? ` · done ${doneBy(src.progress.subs[s.sub].doneAt)}` : ""}</div> : ""}{s.failed ? <span style={{ color: "var(--warn)" }}> · {s.failed} failed</span> : ""}</td><td style={{ textAlign: "right" }}>{s.reviewDocs ? fmtNum(s.reviewDocs) : ""}</td>
                    <td className="sub">{s.syncedAt ? timeAgo(s.syncedAt) : "not yet"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="tx-note" style={{ padding: "0 16px 12px" }}>“Mine” counties are re-checked by the automatic Tennessee check (Directory), which alerts on new filings, and are the default for the reader. Counties marked “county site” post PDFs on their own web sites instead of the portal; those are listed and read the same way. The other {95 - new Set(src.sources.filter((s) => !s.uploads).map((s) => s.county)).size} counties do not publish filings in a way this app can read; their reports are on paper at each election commission.</div>
          </div>
          <CountySites onErr={setErr} />
        </>
      )}
    </>
  );
}

// =============================================================================================
//  Late money: gifts reported in the last days before an election
// =============================================================================================
const BECAME = {
  counted: ["counted", "var(--olive)", "Counted in the totals from this report"],
  repeat: ["in the next report", "var(--muted)", "The same gift is in a later full report and is counted there, once"],
  state: ["in state reports", "var(--muted)", "A state late report: the same gift is in the candidate’s full state reports and is counted there, once"],
  held: ["waiting for review", "var(--warn)", "The reader was not sure of this row, so a person has to confirm it"],
};
export function LateMoney({ onOpenLocal, onOpenEntity }) {
  const [cycle] = useCycle(), [f, setF] = useState({ scope: "", sub: "", q: "", min: "", sort: "" }), [view, setView] = useState("gifts"), [docId, setDocId] = useState(null), [tick, setTick] = useState(0), [asking, setAsking] = useState(false), [said, setSaid] = useState(null);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v, ...(k === "scope" && v === "state" ? { sub: "" } : {}) }));
  // The counties picked on the Tennessee map: their own late reports. A state late report names no county.
  const [place, setPlace] = usePlace();
  const { d, err } = useGet(`/api/tn/local/late?${qs({ ...f, ...(place.length ? { scope: "county", sub: "", counties: placeParam(place) } : {}), cycle, q: f.q.trim().length > 1 ? f.q.trim() : "", t: tick || "" })}`);
  // while state reports wait for the reader, look again now and then
  useEffect(() => { if (!(d?.stateList?.reports?.waiting > 0) && !d?.stateList?.running) return undefined; const t = setTimeout(() => setTick((n) => n + 1), 30_000); return () => clearTimeout(t); }, [d]);
  const right = { textAlign: "right", fontFamily: "var(--font-num)", whiteSpace: "nowrap" }, t = d?.totals, sl = d?.stateList;
  const where = (g) => (g.stateReport || g.state === true ? "State candidate or PAC · filed with the Registry" : [g.office, g.county && `${g.county} County`].filter(Boolean).join(" · "));
  const who = (g, isState) => (g.filerId ? <button className="tx-linkbtn" style={{ color: "var(--bone)" }} onClick={() => onOpenLocal?.(g.filerId)}>{g.filer}</button> : isState && onOpenEntity ? <button className="tx-linkbtn" style={{ color: "var(--bone)" }} onClick={() => onOpenEntity(g.filer)} title="Look this name up in the state’s records">{g.filer}</button> : g.filer);
  const csv = () => downloadCSV("tn-late-gifts.csv", ["report_filed", "gift_date", "donor", "amount", "kind", "city", "state", "employer", "occupation", "given_to", "office", "filed_with", "status"], (d?.gifts || []).map((g) => [g.filed, g.date, g.name, g.amount, g.kind, g.city, g.state, g.employer, g.occupation, g.filer, g.office, g.stateReport ? "state Registry" : `${g.county} County`, BECAME[g.became][0]]));
  const openDoc = (id) => { setDocId(id); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const askNow = async () => { setAsking(true); setSaid(null); try { const r = await post("/api/tn/local/late/sync"); setSaid(r.error ? `The Registry could not be reached: ${r.error}` : r.added || r.changed ? `${plural(r.added, "new state late report")}${r.changed ? `, ${fmtNum(r.changed)} changed` : ""}. The reader takes them next.` : "Nothing new on the Registry’s list."); setTick((n) => n + 1); } catch (e) { setSaid(e.message); } finally { setAsking(false); } };
  return (
    <>
      <p className="tx-lede">Large gifts that arrive in the <b>last ten days before an election</b> are reported at once on a short interim report, days before the next full report. County candidates file theirs with the county election commission; state candidates and PACs file with the Registry of Election Finance.</p>
      {docId && <DocReview docId={docId} onClose={() => setDocId(null)} onChanged={() => setTick((n) => n + 1)} />}
      <div className="tx-panel"><div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        {place.length > 0 ? <span className="sub">County reports only: a state late report names no county.</span> : <div className="tx-seg" role="group" aria-label="Filed with">{[["", "County and state"], ["county", "County"], ["state", "State"]].map(([v, l]) => <button key={v} aria-pressed={f.scope === v} onClick={() => set("scope")(v)}>{l}</button>)}</div>}
        {(f.scope !== "state" || place.length > 0) && <select style={inputStyle} value={place.length === 1 ? (d?.counties || []).find((c) => c.county === place[0])?.sub || "" : place.length ? "" : f.sub} onChange={(e) => { const c = (d?.counties || []).find((x) => x.sub === e.target.value); set("sub")(""); setPlace(c ? [c.county] : []); }} aria-label="County"><option value="">{place.length ? placeText(place) : `Every county (${fmtNum((d?.counties || []).reduce((a, c) => a + c.n, 0))} reports)`}</option>{(d?.counties || []).map((c) => <option key={c.sub} value={c.sub}>{c.county} ({c.n})</option>)}</select>}
        <Period cycle={d?.period?.cycle ?? cycle} note="by the day the report was filed" />
        <div className="tx-seg" role="group" aria-label="Show">{[["gifts", "Gifts"], ["reports", "Reports"]].map(([v, l]) => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{l}</button>)}</div>
        {view === "gifts" && <><input style={{ ...inputStyle, width: 180 }} value={f.q} onChange={(e) => set("q")(e.target.value)} placeholder="Donor name" aria-label="Donor name" />
          <select style={inputStyle} value={f.min} onChange={(e) => set("min")(e.target.value)} aria-label="Smallest gift"><option value="">Any amount</option><option value="1000">$1,000 and up</option><option value="2500">$2,500 and up</option><option value="5000">$5,000 and up</option></select>
          <select style={inputStyle} value={f.sort} onChange={(e) => set("sort")(e.target.value)} aria-label="Order"><option value="">Newest report first</option><option value="amount">Largest first</option></select></>}
      </div>
      {sl && <div className="sub" style={{ marginTop: 10, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span>State late reports: {fmtNum(sl.reports?.n || 0)} on file{sl.reports?.waiting ? `, ${fmtNum(sl.reports.waiting)} waiting for the reader` : ""}{sl.reports?.failed ? `, ${fmtNum(sl.reports.failed)} could not be read` : ""}. The Registry’s list is checked every six hours{sl.at ? `; last checked ${timeAgo(sl.at)}` : "; not checked yet"}.</span>
        <button className="tx-linkbtn" disabled={asking || sl.running} onClick={askNow}>{asking || sl.running ? "Checking…" : "Check now"}</button>
        {sl.error && <span style={{ color: "var(--warn)" }}>Last check failed: {sl.error}</span>}{said && <span role="status">{said}</span>}
      </div>}</div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <div className="fec-empty"><span className="fec-spin">Reading the late reports</span></div>}
      {d && <>
        <div className="tx-kpis">
          <div className="tx-kpi"><span>Late reports</span><b>{fmtNum(t.reports)}</b><small>{f.scope ? "" : `${fmtNum(t.stateReports)} state, ${fmtNum(t.reports - t.stateReports)} county · `}{fmtNum(t.read)} read{t.unread ? `, ${fmtNum(t.unread)} waiting for the reader` : ""}{t.failed ? `, ${fmtNum(t.failed)} could not be read` : ""}</small></div>
          <div className="tx-kpi"><span>Late gifts and loans</span><b>{fmtUSD(t.amount)}</b><small>{plural(t.gifts, "gift")}{f.q.trim().length > 1 || f.min ? " matching" : ""}</small></div>
          <div className="tx-kpi"><span>Waiting for review</span><b>{fmtUSD(t.heldAmount)}</b><small>{plural(t.held, "gift")} the reader was not sure of</small></div>
          <div className="tx-kpi"><span>Counted elsewhere</span><b>{fmtNum(t.repeat + t.state)}</b><small>{fmtNum(t.state)} in state reports, {fmtNum(t.repeat)} in a later county report; never twice</small></div>
        </div>
        {view === "gifts" && (!d.gifts.length ? <div className="fec-empty">No late gift matches.</div> :
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table">
            <thead><tr><th>Report filed</th><th>Donor</th><th style={{ textAlign: "right" }}>Amount</th><th>Given to</th><th>What became of it</th></tr></thead>
            <tbody>{d.gifts.map((g) => <tr key={g.id}>
              <td style={{ whiteSpace: "nowrap" }}><button className="tx-linkbtn" onClick={() => openDoc(g.docId)} title="Open the report">{g.filed || "undated"}</button>{g.date && g.date !== g.filed && <div className="sub">gift dated {g.date}</div>}</td>
              <td>{g.name}<div className="sub">{[g.kind === "loan" ? "loan" : g.kind === "inkind" ? "in kind" : "", [g.city, g.state].filter(Boolean).join(", "), [g.occupation, g.employer].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</div></td>
              <td style={right}>{fmtUSD(g.amount)}</td>
              <td>{who(g, g.stateReport)}<div className="sub">{where(g)}</div></td>
              <td><span className="tx-pill" style={{ borderColor: BECAME[g.became][1], color: BECAME[g.became][1] }} title={BECAME[g.became][2]}>{BECAME[g.became][0]}</span></td></tr>)}</tbody></table></div></div>)}
        {view === "gifts" && t.gifts > d.gifts.length && <div className="tx-note">The first {fmtNum(d.gifts.length)} of {fmtNum(t.gifts)} gifts are listed; the totals above count all of them.</div>}
        {view === "reports" && (!d.reports.length ? <div className="fec-empty">No late report matches.</div> :
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: 900, overflowY: "auto" }}><table className="fec-table">
            <thead><tr><th>Filed</th><th>Candidate or committee</th><th style={{ textAlign: "right" }}>Gifts listed</th><th style={{ textAlign: "right" }}>Total</th><th style={{ textAlign: "right" }}>Largest</th><th>Reading</th></tr></thead>
            <tbody>{d.reports.map((r) => <tr key={r.id}>
              <td style={{ whiteSpace: "nowrap" }}><button className="tx-linkbtn" onClick={() => openDoc(r.id)}>{r.filed || "undated"}</button></td>
              <td>{who(r, r.state)}<div className="sub">{where(r)}</div></td>
              <td style={right}>{r.gifts || "—"}</td><td style={right}>{r.gifts ? fmtUSD(r.total) : "—"}</td><td style={right}>{r.gifts ? fmtUSD(r.biggest) : "—"}</td>
              <td className="sub">{r.efiled ? "filed online" : r.status === "done" ? (r.held ? `read, ${plural(r.held, "row")} waiting for review` : r.gifts ? "read" : "read, no gifts listed") : r.status === "failed" ? "could not be read" : r.status === "reading" ? "being read" : "waiting for the reader"}</td></tr>)}</tbody></table></div></div>)}
        <div className="tx-note">County reports come from the counties whose election commission posts them online. State reports are the ones filed online with the Registry of Election Finance since 2022; the reader works from what each filer typed, and reads the gifts, in-kind gifts and loans (not the spending). A late gift is listed again in the next full report: a county one is counted once, there; a state one is counted in the candidate’s own state reports and never here. Rows the reader was not sure of wait for review. State late reports filed on paper are not in this list. <button className="tx-linkbtn" onClick={csv}>CSV</button></div>
      </>}
    </>
  );
}
