// Three parts of the Admin panel:
//   ReadingStatus  how the reading of PDFs stands: every queue's read, waiting and failed, the last one
//                  finished, the last day's count, and whether the reader is moving (server/sources.js)
//   DataSources    every outside source the app reads, with how it is kept current, when it was last read,
//                  what went wrong last time, and a button to read it now (server/sources.js)
//   ResultsAdmin   the election results: read them now, see which elections and county reports are on
//                  file, and add a county's report for an election (server/results.js)
import { useEffect, useRef, useState } from "react";
import { fmtNum, timeAgo, getJSON } from "./lib.js";
import TN from "./maps/tn-counties.json";

const post = (url, body, method = "POST") => getJSON(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
const whenText = (t) => (t ? new Date(t).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const head = { fontSize: 10, color: "var(--muted)", letterSpacing: ".1em", textTransform: "uppercase" };
const small = { fontSize: 11, padding: "2px 10px" };
const field = { background: "var(--ink)", color: "var(--bone)", border: "1px solid var(--line)", font: "inherit", fontSize: 12, padding: "4px 7px", borderRadius: "var(--radius-sm)" };

// =============================================================================================
//  The reading of PDFs
// =============================================================================================
// It only looks. Nothing here starts, stops or reorders a queue: that stays on each queue's own page.
export function ReadingStatus({ onLeave }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null);
  const load = () => getJSON("/api/admin/reading").then((x) => { setD(x); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, []); // looked at again every half minute while Admin is open
  const openPage = (hash) => (e) => { e.preventDefault(); history.pushState(null, "", hash); window.dispatchEvent(new PopStateEvent("popstate")); onLeave?.(); window.scrollTo({ top: 0 }); };
  const c = d?.queues.find((q) => q.id === "campaigns"), num = { textAlign: "right", fontFamily: "var(--font-num)", whiteSpace: "nowrap" };
  const by = (t) => { const days = (t - Date.now()) / 86_400_000; return days < 1.5 ? "within about a day" : `around ${new Date(t).toLocaleDateString([], { month: "long", day: "numeric" })}`; };
  return (
    <div style={{ borderTop: "1px dashed var(--line)", marginTop: 14, paddingTop: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
        <span style={head}>PDF reading: where it stands</span>
        <button className="fec-btn ghost sm" onClick={load} title="Count again. It changes nothing about the reading.">Look again</button>
        {d && <span className="sub" style={{ fontSize: 10.5 }}>counted {timeAgo(d.checkedAt) || "just now"} · counted again every half minute while this is open</span>}
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin" style={{ fontSize: 11 }}>Counting</span>}
      {c && (
        <div style={{ fontSize: 13, marginBottom: 8 }}>
          {c.waiting === 0 ? <b>Every paper campaign report on file has been read.</b>
            : c.moving ? <><b style={{ color: "var(--olive)" }}>Reading now</b>{d.reader?.current ? <>: {d.reader.current}</> : null}. </>
              : <><b style={{ color: "var(--warn)" }}>Not reading right now</b>: {c.why}. </>}
          {c.waiting > 0 && <>{fmtNum(c.waiting)} paper campaign reports are waiting; {fmtNum(c.day)} finished in the last 24 hours ({fmtNum(c.hour)} in the last hour){c.arrived ? `, and ${fmtNum(c.arrived)} new ones arrived` : ""}.
            {c.perDay && c.doneAt ? <> At about {fmtNum(c.perDay)} a day the queue is empty <b>{by(c.doneAt)}</b>. That is an estimate from the last three days’ pace.</> : c.perDay ? <> The pace is about {fmtNum(c.perDay)} a day.</> : null}</>}
        </div>
      )}
      {d && (
        <div className="fec-table-wrap">
          <table className="fec-table" style={{ fontSize: 12 }}>
            <thead><tr><th>What is read</th><th style={num}>Read</th><th style={num}>Waiting</th><th style={num}>Failed</th><th style={num}>Last 24 hours</th><th>Last one finished</th><th aria-label="Its page" /></tr></thead>
            <tbody>
              {d.queues.map((q) => (
                <tr key={q.id}>
                  <td>{q.name}</td>
                  <td style={num}>{fmtNum(q.read)}</td>
                  <td style={{ ...num, color: q.waiting ? "var(--bone)" : "var(--muted)" }}>{fmtNum(q.waiting)}</td>
                  <td style={{ ...num, color: q.failed ? "var(--warn)" : "var(--muted)" }} title={q.failedWord || (q.failed ? "could not be read; each is listed on its page" : "")}>{fmtNum(q.failed)}{q.failed && q.failedWord ? <div className="sub" style={{ fontSize: 10.5 }}>{q.failedWord}</div> : null}</td>
                  <td style={num}>{q.day == null ? "—" : fmtNum(q.day)}</td>
                  <td className="sub" title={whenText(q.lastAt)}>{q.lastAt ? `${timeAgo(q.lastAt)} · ${whenText(q.lastAt)}` : "never"}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{q.page ? <a className="fec-extlink" href={q.page.hash} onClick={openPage(q.page.hash)} title={q.page.label}>its page ▸</a> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {d?.held && (d.held.entries > 0 || d.held.reports > 0) && <div className="sub" style={{ marginTop: 6 }}>Read but held for you: {fmtNum(d.held.entries)} entries wait in <a className="fec-extlink" href="#/tennessee/review" onClick={openPage("#/tennessee/review")}>Review held entries</a>, and {fmtNum(d.held.reports)} reports are flagged for a look. They count toward no total until you decide.</div>}
      <div className="sub" style={{ marginTop: 4, fontSize: 10.5 }}>A report filed online needs no reading, so it is not counted here. This block only counts: the reader’s hours and order are set under Tennessee › Counties › County and city campaigns › Counties and reader.</div>
    </div>
  );
}

// =============================================================================================
//  Every source, in one list
// =============================================================================================
// onMembers: the member-list download lives in the Admin panel itself (it shows a log), so its row borrows those buttons
// onLeave: called when a row's page link is followed, so Admin closes and the page shows
export function DataSources({ onMembers, onLeave }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState({}); const [busy, setBusy] = useState({});
  const timer = useRef(null);
  const load = () => getJSON("/api/admin/data-sources").then((x) => { setD(x); setErr(null); return x; }).catch((e) => { setErr(e.message); return null; });
  useEffect(() => { load(); return () => clearTimeout(timer.current); }, []);
  // while something is being read, look again every few seconds so its line moves
  useEffect(() => {
    if (!d?.sources?.some((s) => s.running)) return undefined;
    timer.current = setTimeout(load, 4000);
    return () => clearTimeout(timer.current);
  }, [d]);
  const run = async (s) => {
    if (s.run.special === "members") { onMembers?.run(); return; }
    if (s.run.special === "scroll") { document.getElementById(s.run.target)?.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    if (s.run.confirm && !window.confirm(s.run.confirm)) return;
    setMsg((m) => ({ ...m, [s.id]: "" })); setBusy((b) => ({ ...b, [s.id]: true }));
    try {
      // a GET reads the source there and then and answers when it is done; a POST starts a run that the list then follows
      if (s.run.method === "GET") { await getJSON(s.run.url); setMsg((m) => ({ ...m, [s.id]: "read just now" })); }
      else { await post(s.run.url, s.run.body); setMsg((m) => ({ ...m, [s.id]: "started" })); }
    } catch (e) { setMsg((m) => ({ ...m, [s.id]: `could not be read: ${e.message}` })); }
    finally { setBusy((b) => ({ ...b, [s.id]: false })); }
    setTimeout(load, 800);
  };
  const openPage = (hash) => (e) => { e.preventDefault(); history.pushState(null, "", hash); window.dispatchEvent(new PopStateEvent("popstate")); onLeave?.(); window.scrollTo({ top: 0 }); };
  const groups = d ? [...new Set(d.sources.map((s) => s.group))] : [];
  const count = (k, f = () => true) => (d ? d.sources.filter((s) => s.kind === k && f(s)).length : 0);
  return (
    <div style={{ borderTop: "1px dashed var(--line)", marginTop: 14, paddingTop: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
        <span style={head}>Data sources: how each one is kept current</span>
        <button className="fec-btn ghost sm" onClick={load} title="Read this list again. It asks nothing of the outside sources.">Look again</button>
        {d && <span className="sub" style={{ fontSize: 10.5 }}>{d.sources.length} sources · {count("schedule", (s) => s.auto)} on a schedule{count("schedule", (s) => !s.auto) ? ` · ${count("schedule", (s) => !s.auto)} with their schedule switched off` : ""} · {count("button")} read by a button · {count("asked") + count("once")} read as pages need them{count("upload") ? ` · ${count("upload")} you upload` : ""}{count("neither") ? ` · ${count("neither")} with neither` : ""}</span>}
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin" style={{ fontSize: 11 }}>Reading the list</span>}
      {d && (
        <div className="fec-table-wrap">
          <table className="fec-table" style={{ fontSize: 12 }}>
            <thead><tr><th>Source</th><th>Kept current by</th><th>Last read</th><th>Next</th><th aria-label="Read now" /></tr></thead>
            <tbody>
              {groups.map((g) => [
                <tr key={`g-${g}`}><td colSpan={5} style={{ ...head, paddingTop: 12, borderBottom: "1px solid var(--line)" }}>{g}</td></tr>,
                ...d.sources.filter((s) => s.group === g).map((s) => (
                  <tr key={s.id}>
                    <td style={{ maxWidth: 300 }}><b style={{ fontWeight: 600 }}>{s.name}</b><div className="sub">{s.what}{s.from ? ` · ${s.from}` : ""}</div></td>
                    <td style={{ maxWidth: 300 }}>
                      {s.kind === "schedule" && s.auto ? <span className="tx-pill" style={{ borderColor: "var(--olive)", color: "var(--olive)" }}>schedule</span>
                        : s.kind === "schedule" ? <span className="tx-pill" style={{ borderColor: "var(--warn)", color: "var(--warn)" }}>schedule off</span>
                        : s.kind === "button" ? <span className="tx-pill">button</span>
                        : s.kind === "upload" ? <span className="tx-pill">you upload</span>
                        : s.kind === "asked" ? <span className="tx-pill">when a page asks</span>
                        : s.kind === "once" ? <span className="tx-pill">read once</span>
                        : <span className="tx-pill" style={{ borderColor: "var(--warn)", color: "var(--warn)" }}>neither</span>}
                      <div className="sub" style={{ marginTop: 2 }}>{s.keeps}</div>
                      {s.note && <div className="sub" style={{ marginTop: 2, color: "var(--warn)" }}>{s.note}</div>}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {s.running ? <span className="fec-spin" style={{ fontSize: 11 }}>{s.doing || "reading now"}</span> : s.lastAt ? <span title={whenText(s.lastAt)}>{timeAgo(s.lastAt)}</span> : <span className="sub">{s.lastText || "not recorded"}</span>}
                      {s.error && <div style={{ color: "var(--rose)", whiteSpace: "normal", maxWidth: 260, fontSize: 11 }}>last problem: {s.error}</div>}
                    </td>
                    <td className="sub" style={{ whiteSpace: "nowrap" }}>{s.nextAt ? whenText(s.nextAt) : s.nextText || "—"}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      {s.run && <button className="fec-btn ghost" style={small} disabled={!!s.running || !!busy[s.id] || (s.run.special === "members" && onMembers?.running)} onClick={() => run(s)} title={s.run.tip || "Read this source now"}>{s.running || busy[s.id] || (s.run.special === "members" && onMembers?.running) ? "Reading…" : s.run.label || "Read now"}</button>}
                      {s.run?.special === "members" && <div><button className="tx-linkbtn" style={{ fontSize: 11 }} disabled={onMembers?.reloading} onClick={() => onMembers?.reload()} title="Reads the member list again and recolours the district map">{onMembers?.reloading ? "Reloading…" : "Reload the member list"}</button></div>}
                      {s.page && <div><a className="fec-extlink" style={{ fontSize: 11 }} href={s.page.hash} onClick={openPage(s.page.hash)} title="Opens the page where this source’s own controls are">{s.page.label} ▸</a></div>}
                      {msg[s.id] && <div className="sub" style={{ color: /could not/.test(msg[s.id]) ? "var(--rose)" : "var(--olive)" }}>{msg[s.id]}</div>}
                    </td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      )}
      {d && <div className="sub" style={{ marginTop: 6, fontSize: 10.5 }}>A button refuses a second run while one is going. When a read fails or comes back short, what was stored before is kept and the problem is shown under “Last read”.</div>}
    </div>
  );
}

// =============================================================================================
//  The state's own count: a link straight to its file, and an upload
// =============================================================================================
const dayLong = (t) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
function StateFile() {
  const [d, setD] = useState(null); const [pick, setPick] = useState(""); const [other, setOther] = useState("");
  const [file, setFile] = useState(null); const [look, setLook] = useState(null); const [busy, setBusy] = useState(""); const [msg, setMsg] = useState("");
  const input = useRef(null);
  const self = useRef(null);
  // another page may have sent the reader here for one election: it is chosen, and the block is brought into view
  const asked = (list) => {
    let want = ""; try { want = sessionStorage.getItem("stateFileElection") || ""; sessionStorage.removeItem("stateFileElection"); } catch { /* private mode */ }
    if (!/^\d{4}-\d\d-\d\d$/.test(want)) return false;
    if (list.some((e) => e.id === want)) setPick(want); else { setPick("other"); setOther(want); }
    setTimeout(() => self.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
    return true;
  };
  const load = () => getJSON("/api/results/state-files").then((x) => { setD(x); if (!asked(x.elections)) setPick((p) => p || x.elections[0]?.id || ""); }).catch((e) => setMsg(`Not read: ${e.message}`));
  useEffect(() => { load(); const again = () => load(); window.addEventListener("fec-open-admin", again); return () => window.removeEventListener("fec-open-admin", again); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const id = pick === "other" ? other : pick, el = d?.elections.find((e) => e.id === id) || null, valid = /^\d{4}-\d\d-\d\d$/.test(id);
  const link = el?.link || (d ? { url: d.page, direct: false, how: "Opens the state’s results page. Under the election’s date, choose “Results by Precinct Spreadsheet”, save the file, then upload it here." } : null);
  const send = async (f, save) => {
    const res = await fetch(`/api/results/state-file?${new URLSearchParams({ election: valid ? id : "", name: f.name, save: save ? "1" : "0" })}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: f });
    return { ok: res.ok, data: await res.json().catch(() => null) };
  };
  const choose = async (f) => { // look at the file first: nothing is saved yet
    setFile(f); setLook(null); setMsg(""); if (!f) return;
    setBusy("Reading the file");
    try { const r = await send(f, false); setLook(r.data || { ok: false, problems: ["The app did not answer."] }); } catch (e) { setLook({ ok: false, problems: [e.message] }); } finally { setBusy(""); }
  };
  const save = async () => {
    setBusy("Saving");
    try { const r = await send(file, true); if (r.ok && r.data?.saved) { setMsg(`Saved: the ${r.data.election.name} count now comes from ${file.name}. The county map, Federal races and Election results show it.`); setD(r.data.files); cancel(); window.dispatchEvent(new CustomEvent("fec-state-file-saved")); } else setLook(r.data || { ok: false, problems: ["The app did not answer."] }); }
    catch (e) { setLook({ ok: false, problems: [e.message] }); } finally { setBusy(""); }
  };
  const cancel = () => { setFile(null); setLook(null); if (input.current) input.current.value = ""; };
  return (
    <div id="state-file" ref={self} style={{ borderTop: "1px dashed var(--line)", marginTop: 12, paddingTop: 10, scrollMarginTop: 120 }}>
      <div style={{ ...head, marginBottom: 6 }}>Tennessee’s official count: get the state’s file, then upload it</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <select style={field} value={pick} onChange={(e) => { setPick(e.target.value); cancel(); setMsg(""); }} aria-label="Election">
          {(d?.elections || []).map((e) => <option key={e.id} value={e.id}>{e.name}{e.onFile ? " · on file" : ""}</option>)}
          <option value="other">Another election…</option>
        </select>
        {pick === "other" && <input style={{ ...field, width: 130 }} value={other} onChange={(e) => setOther(e.target.value.trim())} placeholder="YYYY-MM-DD" aria-label="Election day, as YYYY-MM-DD" />}
        {link && <a className="fec-btn ghost" style={{ ...small, textDecoration: "none" }} href={link.url} target="_blank" rel="noopener noreferrer" title={link.how}>{link.direct ? "1. Get the state’s file ↗" : "1. Open the state’s results page ↗"}</a>}
        <label className="fec-btn ghost" style={{ ...small, cursor: "pointer" }} title="Choose the spreadsheet you saved from the state. It is checked and shown before anything is saved.">2. Upload the file
          <input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style={{ display: "none" }} onChange={(e) => choose(e.target.files?.[0] || null)} />
        </label>
        {busy && <span className="fec-spin" style={{ fontSize: 11 }}>{busy}</span>}
      </div>
      {link && <div className="sub" style={{ fontSize: 11, marginTop: 4 }}>{link.direct ? "The link goes straight to the state’s spreadsheet for this election, in your own browser." : link.how}</div>}
      <div style={{ fontSize: 12, marginTop: 4 }}>
        {el?.onFile ? <>On file for this election: {fmtNum(el.onFile.races)} races in {el.onFile.counties} counties, {fmtNum(el.onFile.votes)} votes · {el.uploaded ? <>from <b>{el.uploaded.name || "a file"}</b>, uploaded {dayLong(el.uploaded.at)}</> : "read by the app before uploads were added"}</> : valid ? <span className="sub">Nothing on file for this election yet.</span> : null}
      </div>
      {msg && <div style={{ fontSize: 12, marginTop: 4, color: /^Not /.test(msg) ? "var(--rose)" : "var(--olive)" }}>{msg}</div>}
      {look && !look.ok && (
        <div style={{ marginTop: 8, fontSize: 12, color: "var(--rose)" }} role="alert">
          <b>Not saved. Nothing stored was changed.</b>{(look.problems || []).map((p) => <div key={p}>{p}</div>)}
          <button className="fec-btn ghost" style={{ ...small, marginTop: 6 }} onClick={cancel}>Choose another file</button>
        </div>
      )}
      {look?.ok && (
        <div style={{ marginTop: 8, border: "1px solid var(--line)", borderRadius: "var(--radius-sm)", padding: "10px 12px", fontSize: 12 }}>
          <div><b>{file?.name}</b> is the state’s file for the <b>{look.election.name}</b> {look.election.what}: {fmtNum(look.races)} races in {look.counties} counties, {fmtNum(look.votes)} votes, from {fmtNum(look.precinctRows)} precinct lines{look.types?.length ? ` (${look.types.join(", ")})` : ""}.</div>
          <div style={{ marginTop: 4 }}>
            {look.stored ? <>Against what is stored: {look.unchanged} race{look.unchanged === 1 ? "" : "s"} the same, {look.adds.length} new, {new Set(look.changed.map((c) => c.race)).size} with a changed count{look.kept ? `, and ${look.kept} stored race${look.kept === 1 ? "" : "s"} not in this file, which stay${look.kept === 1 ? "s" : ""}` : ""}.</> : <>Nothing is stored for this election yet: every race here is new.</>}
          </div>
          {look.adds.length > 0 && look.stored && <div className="sub">New: {look.adds.slice(0, 8).join("; ")}{look.adds.length > 8 ? `; and ${look.adds.length - 8} more` : ""}</div>}
          {look.changed.length > 0 && <div className="sub">Changed: {look.changed.slice(0, 6).map((c) => `${c.race}, ${c.candidate}: ${c.was == null ? "not stored" : fmtNum(c.was)} → ${fmtNum(c.now)}`).join("; ")}{look.changed.length > 6 ? "; …" : ""}</div>}
          <table className="fec-table" style={{ fontSize: 12, marginTop: 6 }}>
            <thead><tr><th>To check it by: the races every county voted in</th><th>Leaders in the file</th></tr></thead>
            <tbody>{look.headline.map((h) => <tr key={`${h.race}|${h.type}`}><td>{h.race}{h.type && !/^(State )?General$/i.test(h.type) ? ` (${h.type})` : ""}<div className="sub">{fmtNum(h.votes)} votes, {h.counties} counties</div></td><td>{h.lines.map((l) => `${l.name} ${fmtNum(l.votes)} (${l.share}%)`).join(" · ")}</td></tr>)}</tbody>
          </table>
          <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button className="fec-btn" style={small} disabled={!!busy} onClick={save}>Save these results</button>
            <button className="fec-btn ghost" style={small} disabled={!!busy} onClick={cancel}>Cancel</button>
            <span className="sub">Saving replaces each race in the file with the file’s count, for this election only. It is shown as the state’s official count, with today as the upload date.</span>
          </div>
        </div>
      )}
      <div className="sub" style={{ marginTop: 6, fontSize: 10.5 }}>The app asks the state’s servers for nothing here: the link opens in your browser, and the file comes back through the upload. A PDF, a file cut short, a file for another election, or one covering fewer counties than what is stored is refused and changes nothing.</div>
    </div>
  );
}

// =============================================================================================
//  Election results
// =============================================================================================
export function ResultsAdmin() {
  const [st, setSt] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState("");
  const [form, setForm] = useState({ county: "", election: "", url: "", title: "" });
  const timer = useRef(null);
  const load = () => getJSON("/api/results/status").then((x) => { setSt(x); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); return () => clearTimeout(timer.current); }, []);
  useEffect(() => { if (!st?.running) return undefined; timer.current = setTimeout(load, 3000); return () => clearTimeout(timer.current); }, [st]);
  const read = async (all) => { setMsg(""); try { setSt(await post("/api/results/refresh", { all })); } catch (e) { setMsg(`Could not start: ${e.message}`); } };
  const add = async (e) => {
    e.preventDefault(); setMsg("");
    try { setSt(await post("/api/results/docs", form)); setForm({ county: "", election: form.election, url: "", title: "" }); setMsg("Added. It is being read now."); }
    catch (x) { setMsg(`Not added: ${x.message}`); }
  };
  const remove = async (d) => {
    if (!window.confirm(`Remove ${d.county} County’s report for ${d.election} from the list? Its contests come off the county page.`)) return;
    try { setSt(await getJSON(`/api/results/docs?url=${encodeURIComponent(d.url)}`, { method: "DELETE" })); } catch (x) { setMsg(`Not removed: ${x.message}`); }
  };
  const counties = [...TN.counties].map((c) => c.name).sort();
  return (
    <div style={{ borderTop: "1px dashed var(--line)", marginTop: 14, paddingTop: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
        <span style={head}>Election results</span>
        <button className="fec-btn ghost" style={small} disabled={!st || st.running} onClick={() => read(false)}
          title="Reads Call the Map’s results files, the FEC’s summary of campaigns and the county reports on the list. Each general election from 2026 to the one now due is looked for, so a new election is picked up by the same button.">{st?.running ? "Reading…" : "Read vote results now"}</button>
        <button className="fec-btn ghost" style={small} disabled={!st || st.running} onClick={() => read(true)}
          title="The same, and also reads again what is normally left alone: elections already certified throughout and county reports that have not changed.">Read everything again</button>
        {st?.running && <span className="fec-spin" style={{ fontSize: 11 }}>{st.what || "starting"}</span>}
        {msg && <span style={{ fontSize: 11, color: /^(Could not|Not )/.test(msg) ? "var(--rose)" : "var(--olive)" }}>{msg}</span>}
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {st && (
        <>
          <div style={{ fontSize: 12, marginBottom: 6 }}>
            Last {st.errors?.length ? "tried" : "read"} {st.lastRunAt ? timeAgo(st.lastRunAt) : "never"} · read again {st.every}{st.next ? ` (next ${whenText(st.next)})` : ""}.
            {(st.elections || []).map((e) => <span key={e.id}> · {e.name}: {fmtNum(e.races)} races, {fmtNum(e.certified)} certified</span>)}
            {!st.elections?.length && <span className="sub"> · no results on file yet</span>}
            {st.money?.cycles?.length ? <span> · campaign money for {st.money.cycles.map((c) => `${Number(c.cycle) - 1}–${c.cycle}`).join(", ")}</span> : null}
          </div>
          {(st.errors || []).map((x) => <div key={x} style={{ fontSize: 11, color: "var(--rose)" }}>Last problem: {x}</div>)}
          {(st.notes || []).map((x) => <div key={x} className="sub" style={{ fontSize: 11 }}>{x}</div>)}
          <div className="fec-table-wrap" style={{ marginTop: 8 }}>
            <table className="fec-table" style={{ fontSize: 12 }}>
              <thead><tr><th>County report</th><th>Election</th><th>Read</th><th>Says of itself</th><th aria-label="Remove" /></tr></thead>
              <tbody>
                {(st.countyDocs || []).map((d) => (
                  <tr key={`${d.election}|${d.url}`}>
                    <td><b style={{ fontWeight: 600 }}>{d.county}</b> <a className="fec-extlink" href={d.url} target="_blank" rel="noopener noreferrer">{d.title} ↗</a>{d.mine && <span className="tx-pill" style={{ marginLeft: 6 }}>added by you</span>}</td>
                    <td className="sub">{d.election}</td>
                    <td>{d.ok ? <span title={whenText(d.readAt)}>{timeAgo(d.readAt)}</span> : d.error ? <span style={{ color: "var(--rose)" }}>could not be read: {d.error}</span> : <span className="sub">not read yet</span>}{d.ok && d.error ? <div style={{ color: "var(--rose)", fontSize: 11 }}>last look failed: {d.error}</div> : null}</td>
                    <td className="sub">{d.says || (d.ok ? "does not say" : "")}</td>
                    <td style={{ textAlign: "right" }}>{d.mine && <button className="fec-btn ghost" style={small} onClick={() => remove(d)}>Remove</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form onSubmit={add} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
            <b style={{ fontSize: 12 }}>Add a county’s results report</b>
            <select style={field} value={form.county} onChange={(e) => setForm({ ...form, county: e.target.value })} aria-label="County" required><option value="">County</option>{counties.map((c) => <option key={c}>{c}</option>)}</select>
            <input style={{ ...field, width: 130 }} list="results-elections" value={form.election} onChange={(e) => setForm({ ...form, election: e.target.value })} placeholder="2026-08-06" aria-label="Election day, as YYYY-MM-DD" required />
            <datalist id="results-elections">{(st.tnElections || []).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</datalist>
            <input style={{ ...field, flex: 1, minWidth: 240 }} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://… the report on the county’s own site (a PDF with text, or a page of tables)" aria-label="Address of the report" required />
            <input style={{ ...field, width: 170 }} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Its title (optional)" aria-label="Title of the report" />
            <button className="fec-btn ghost" style={small} disabled={st.running}>Add and read</button>
          </form>
          <div className="sub" style={{ marginTop: 6, fontSize: 10.5 }}>
            Adding a report is how a later election, or a county not yet covered, gets its county and city races: the layout is worked out from the report. A scan cannot be read. The site’s own terms are yours to judge before adding it.
            {" "}Tennessee’s state and federal counts come from the Secretary of State’s spreadsheet, which you download and upload just below; an election saved there appears on the county map by itself.
          </div>
          <StateFile />
          {st.gaps && <details style={{ marginTop: 6 }}><summary className="sub" style={{ cursor: "pointer", fontSize: 11 }}>Counties whose own results are not read, and why ({Object.keys(st.gaps).length})</summary>
            <div style={{ fontSize: 11, marginTop: 4 }}>{Object.entries(st.gaps).sort().map(([c, why]) => <div key={c}><b>{c}</b> <span className="sub">{why}</span></div>)}</div></details>}
        </>
      )}
    </div>
  );
}
