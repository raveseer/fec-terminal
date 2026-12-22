// Tennessee → Donors and state money: companies the state pays and who gives on their behalf, and the
// gifts legislators received around each bill they voted on. Facts and dates only; nothing is scored.
import { go } from "./route.js";
import { useEffect, useRef, useState } from "react";
import { post, qs, inputStyle, num, row, plural, partyPill, Seg, useGet, Pager, Cycle, useCycle, years } from "./parts.jsx";
import { fmtUSD, fmtUSDshort, fmtNum, timeAgo, downloadCSV } from "./lib.js";

const DAYS = [30, 60, 90, 180];
const seatOf = (d) => { const m = String(d || "").match(/([HS])D?-?0*(\d+)/i); return m ? `${m[1].toUpperCase() === "H" ? "House" : "Senate"} ${m[2]}` : ""; };
const apart = (days, what) => (days === 0 ? `same day as ${what}` : `${plural(Math.abs(days), "day")} ${days > 0 ? "before" : "after"} ${what}`);
const Days = ({ value, onChange, what }) => <label className="sub" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>Within <select style={inputStyle} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Days either side">{DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}</select> of {what}</label>;

// =============================================================================================
//  One company
// =============================================================================================
function Company({ id, cycle, to, onClose, onOpenDonor, onChanged }) {
  const [days, setDays] = useState(90), [near, setNear] = useState(false), [busy, setBusy] = useState(false), [err2, setErr] = useState(null);
  const { d, err, reload } = useGet(id ? `/api/tn/paid/company?${qs({ key: id, days, near: near ? "1" : "", cycle, to })}` : null);
  const ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [id]);
  const settle = async (org, decision) => { setBusy(true); setErr(null); try { await post("/api/tn/paid/link", { org, payee: org, decision }); await reload(); onChanged?.(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)", scrollMarginTop: 80 }} ref={ref}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>{d?.name || "Company"}</h3><button className="fec-btn ghost sm" onClick={onClose}>Close</button>
      </div>
      {d?.names?.length > 1 && <div className="sub">Also on the state’s lists as {d.names.slice(1).join("; ")}</div>}
      {(err || err2) && <div className="fec-error" role="alert">{err || err2}</div>}
      {!d && !err && <span className="fec-spin">Reading the state’s lists and the gifts</span>}
      {d && (
        <>
          <div className="tx-kpis">
            <div className="tx-kpi"><span>State contracts</span><b>{d.contracts.length ? fmtUSDshort(d.contractTotal) : "—"}</b><small>{plural(d.contracts.length, "contract")}, at their maximum value</small></div>
            <div className="tx-kpi"><span>State grants</span><b>{d.incentives.length ? fmtUSDshort(d.incentiveTotal) : "—"}</b><small>{plural(d.incentives.length, "FastTrack project")}</small></div>
            <div className="tx-kpi"><span>Paid by the state</span><b>{d.paidBy.length ? fmtUSDshort(d.paid) : "—"}</b><small>{d.paidBy.length ? `checkbook, fiscal ${d.paidBy[d.paidBy.length - 1].fy} to ${d.paidBy[0].fy}` : "not in the checkbook years on file"}</small></div>
            <div className="tx-kpi"><span>Given{d.cycle ? ` in ${years(d.cycle)}` : ", all years on file"}</span><b>{fmtUSD(d.given)}</b><small>{plural(d.gifts, "gift")}{d.toPacs > 0 ? `, ${fmtUSD(d.toPacs)} of it to politicians’ PACs and parties` : ""}</small></div>
            <div className="tx-kpi"><span>Within {d.days} days</span><b>{fmtUSD(d.near)}</b><small>of a contract start or a grant</small></div>
          </div>
          <div style={{ ...row, marginTop: 12 }}><Days value={days} onChange={setDays} what="a contract start or grant" /><label className="sub"><input type="checkbox" checked={near} onChange={(e) => setNear(e.target.checked)} /> Only those gifts</label></div>
          {d.orgs.length > 0 && <div style={{ marginTop: 12, fontSize: 13 }}>
            <b style={{ fontWeight: 600 }}>Counted under</b>
            {d.orgs.map((o) => <div key={o.key} className="sub" style={{ marginTop: 2 }}>{o.name}: {[o.selfN ? `${fmtUSD(o.selfTotal)} from the company or its PAC` : "", o.staffN ? `${fmtUSD(o.staffTotal)} from ${plural(o.staff, "person", "people")} who list it as employer` : ""].filter(Boolean).join(", ")}
              {o.approved ? " · joined by you" : <> · same name <button className="tx-linkbtn" disabled={busy} onClick={() => settle(o.key, "different")}>Not this company</button></>}</div>)}
            {d.oneWord && d.orgs.some((o) => !o.approved) && <div className="tx-note warn">This is a one-word name, so another business could share it. Check before relying on it.</div>}
          </div>}
          <div className="tx-cols">
            <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}><table className="fec-table">
              <thead><tr><th>Started</th><th>Contract or grant</th><th style={{ textAlign: "right" }}>Amount</th></tr></thead>
              <tbody>
                {d.incentives.map((r, i) => <tr key={`i${i}`}><td style={{ whiteSpace: "nowrap" }}>{r.landed || "—"}</td><td>FastTrack grant, {r.county} County<div className="sub">{plural(r.jn || 0, "new job")} pledged{r.status === "pending" ? " · not under contract yet" : ""}</div></td><td style={num}>{fmtUSD(r.total)}</td></tr>)}
                {d.contracts.map((r) => <tr key={r.contract}><td style={{ whiteSpace: "nowrap" }}>{r.begin || "—"}</td><td>{r.descr || r.type}<div className="sub">#{r.contract} · ends {r.expire || "—"}</div></td><td style={num}>{fmtUSD(r.amount)}</td></tr>)}
                {d.paidBy.map((r) => <tr key={`p${r.fy}`}><td style={{ whiteSpace: "nowrap" }}>fiscal {r.fy}</td><td>Paid by the state<div className="sub">state checkbook, July {r.fy - 1} to June {r.fy}</div></td><td style={num}>{fmtUSD(r.amount)}</td></tr>)}
                {!d.contracts.length && !d.incentives.length && !d.paidBy.length && <tr><td colSpan={3} className="sub">Nothing on the state’s lists.</td></tr>}
              </tbody></table></div></div>
            <div className="tx-panel"><h3>Who received it</h3><ol className="tx-rank">{d.recipients.slice(0, 25).map((r) => <li key={r.rid}><span className="nm">{r.recipient}<span className="sub"> · {[r.office.replace("House of Representatives", "House"), r.district && Number(r.district)].filter(Boolean).join(" ")}</span></span><span className="amt">{fmtUSD(r.total)}</span></li>)}</ol></div>
          </div>
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}><table className="fec-table">
            <thead><tr><th>Date</th><th>Donor</th><th>Gave to</th><th style={{ textAlign: "right" }}>Amount</th><th>Nearest contract start or grant</th></tr></thead>
            <tbody>{d.list.map((g, i) => <tr key={i}><td style={{ whiteSpace: "nowrap" }}>{g.date || "undated"}</td><td><button className="tx-linkbtn" style={{ color: "var(--bone)" }} onClick={() => onOpenDonor?.(g.name)}>{g.name}</button><div className="sub">{g.self ? "the company or its PAC" : "employee"}</div></td><td>{g.recipient}<div className="sub">{g.pac ? "a politician’s PAC, a party or a caucus" : g.office}</div></td><td style={num}>{fmtUSD(g.amount)}</td>
              <td>{g.near ? <>{apart(g.near.days, g.near.what === "grant" ? "a grant" : `contract #${g.near.ref}`)}<div className="sub">{g.near.date} · {fmtUSDshort(g.near.amount)}</div></> : <span className="sub">—</span>}</td></tr>)}</tbody></table></div></div>
          {d.gifts > d.list.length && <div className="tx-note">The newest {fmtNum(d.list.length)} of {fmtNum(d.gifts)} gifts are listed.</div>}
        </>
      )}
    </div>
  );
}

function Companies({ seed, onOpenDonor, onNames }) {
  const [cycle] = useCycle(), [f, setF] = useState({ q: "", who: "", office: "", days: 90, near: "", public: "", sort: "given", to: "", min: "100000" }), [off, setOff] = useState(0), [open, setOpen] = useState(seed?.company || null);
  useEffect(() => { if (seed?.t) setOpen(seed.company || null); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const moved = useRef(false);
  useEffect(() => { if (open) moved.current = true; if (moved.current) go({ view: "tennessee", sub: "paid", company: open }); }, [open]);
  const set = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setOff(0); };
  useEffect(() => { setOff(0); }, [cycle]); // the app's period changed: back to the first page
  const { d, err, busy, reload } = useGet(`/api/tn/paid?${qs({ ...f, cycle, offset: off || "" })}`);
  // the state checkbook is read in the background; asking how far it has got also starts it
  const [bookTick, setBookTick] = useState(0), book = useGet(`/api/tn/state/payments?t=${bookTick}`).d, wasReading = useRef(false);
  useEffect(() => { if (!book?.reading) { if (wasReading.current) { wasReading.current = false; reload(); } return undefined; } wasReading.current = true; const t = setTimeout(() => setBookTick((n) => n + 1), 8000); return () => clearTimeout(t); }, [book]); // eslint-disable-line react-hooks/exhaustive-deps
  const paidLabel = d?.paidYears ? `fiscal ${d.paidYears[0]} and ${d.paidYears[1]}` : book?.from ? `fiscal ${book.from} to ${book.to}` : "state checkbook";
  const csv = () => downloadCSV(`tn-state-paid-donors${cycle ? `-${cycle}` : ""}.csv`, ["company", "contracts", "contract_maximum", "grants", "grant_total", `paid_by_state_${paidLabel.replace(/\W+/g, "_")}`, "given", "to_politicians_pacs_and_parties", "by_company_or_pac", "by_employees", `within_${f.days}_days`, "gifts", "last_gift"], (d?.rows || []).map((r) => [r.names.join(" | "), r.contracts, r.contractTotal, r.incentives, r.incentiveTotal, r.paid, r.given, r.toPacs, r.self, r.staff, r.near, r.gifts, r.last]));
  return (
    <>
      {open && <Company id={open} cycle={cycle} to={f.to} onClose={() => setOpen(null)} onOpenDonor={onOpenDonor} onChanged={reload} />}
      <div className="tx-panel"><div style={row}>
        <input style={{ ...inputStyle, width: 220 }} value={f.q} onChange={(e) => set("q")(e.target.value)} placeholder="Company name" aria-label="Company name" />
        <Cycle value={cycle} list={d?.cycles} />
        <Seg label="Who gave" value={f.who} onChange={set("who")} options={[["", "Everyone"], ["self", "Company or PAC"], ["staff", "Employees"]]} />
        <Seg label="Gave to" value={f.to} onChange={set("to")} options={[["", "Candidates and PACs"], ["cand", "Candidates"], ["pac", "Politicians’ PACs and parties"]]} />
        <select style={inputStyle} value={f.office} onChange={(e) => set("office")(e.target.value)} aria-label="Office"><option value="">Every state office</option><option value="governor">Governor</option><option value="senate">State Senate</option><option value="house">State House</option></select>
        <select style={inputStyle} value={f.sort} onChange={(e) => set("sort")(e.target.value)} aria-label="Sort"><option value="given">Most given</option><option value="near">Most given near a contract or grant</option><option value="state">Largest contracts and grants</option><option value="paid">Most paid by the state</option><option value="last">Latest gift</option><option value="name">Name</option></select>
        <select style={inputStyle} value={f.min} onChange={(e) => set("min")(e.target.value)} aria-label="State money"><option value="">Any amount of state money</option><option value="100000">$100,000 or more from the state</option><option value="1000000">$1 million or more from the state</option></select>
        <select style={inputStyle} value={f.public} onChange={(e) => set("public")(e.target.value)} aria-label="Kind"><option value="">Companies and nonprofits</option><option value="1">Governments, schools and utilities</option></select>
      </div>
      <div style={{ ...row, marginTop: 10 }}><Days value={f.days} onChange={set("days")} what="a contract start or grant" /><label className="sub"><input type="checkbox" checked={f.near === "1"} onChange={(e) => set("near")(e.target.checked ? "1" : "")} /> Only gifts in that window</label>
        {busy && <span className="fec-spin" />}{book?.reading && <span className="sub"><span className="fec-spin" /> Reading the state checkbook for fiscal {book.reading}</span>}{book?.error && !book.reading && <span className="sub" style={{ color: "var(--warn)" }}>The state checkbook could not be read: {book.error}</span>}{d?.toCheck > 0 && <button className="tx-linkbtn" style={{ marginLeft: "auto" }} onClick={onNames}>{fmtNum(d.toCheck)} more names may be one of these companies ▸</button>}</div></div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && <>
        <div className="tx-kpis">
          <div className="tx-kpi"><span>{f.public ? "Public bodies" : "Companies"} with donors</span><b>{fmtNum(d.total)}</b><small>of {fmtNum(d.payees)} the state pays</small></div>
          <div className="tx-kpi"><span>Given{cycle ? ` in ${years(cycle)}` : ", all years on file"}</span><b>{fmtUSDshort(d.totals.given)}</b><small>{f.to === "pac" ? "to politicians’ PACs, parties and caucuses" : f.to === "cand" ? "to state candidates" : `${fmtUSDshort(d.totals.toPacs)} of it to politicians’ PACs and parties`}</small></div>
          <div className="tx-kpi"><span>By the company or its PAC</span><b>{fmtUSDshort(d.totals.self)}</b><small>employees gave {fmtUSDshort(d.totals.staff)}</small></div>
          <div className="tx-kpi"><span>Within {d.days} days</span><b>{fmtUSDshort(d.totals.near)}</b><small>{plural(d.totals.nearGifts, "gift")} near a contract start or grant</small></div>
        </div>
        {!d.rows.length ? <div className="fec-empty">Nothing matches.</div> :
          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table">
            <thead><tr><th>Company</th><th style={{ textAlign: "right" }}>Contracts and grants</th><th style={{ textAlign: "right" }}>Paid by the state<div className="sub" style={{ fontWeight: 400 }}>{paidLabel}</div></th><th style={{ textAlign: "right" }}>Company or PAC gave</th><th style={{ textAlign: "right" }}>Employees gave</th><th style={{ textAlign: "right" }}>Within {d.days} days</th><th>Last gift</th></tr></thead>
            <tbody>{d.rows.map((r) => <tr key={r.key}>
              <td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => setOpen(r.key)}>{r.name}</button>{r.lobbies && <span className="tx-pill" style={{ marginLeft: 6 }} title="On the state lobbying roster">lobbies</span>}{r.oneWord && <span className="tx-pill" style={{ marginLeft: 6, borderColor: "var(--warn)", color: "var(--warn)" }} title="Matched on a one-word name, which another business could share">check the name</span>}{r.approved > 0 && <span className="tx-pill" style={{ marginLeft: 6 }}>joined by you</span>}</td>
              <td style={num}>{r.contracts || r.incentives ? fmtUSDshort(r.contractTotal + r.incentiveTotal) : "—"}<div className="sub">{[r.contracts ? plural(r.contracts, "contract") : "", r.incentives ? plural(r.incentives, "grant") : ""].filter(Boolean).join(", ")}</div></td>
              <td style={num}>{r.paid ? fmtUSDshort(r.paid) : "—"}</td>
              <td style={num}>{r.self ? fmtUSD(r.self) : "—"}</td><td style={num}>{r.staff ? fmtUSD(r.staff) : "—"}{r.people > 0 && <div className="sub">{plural(r.people, "person", "people")}</div>}</td>
              <td style={num}>{r.near ? fmtUSD(r.near) : "—"}{r.nearGifts > 0 && <div className="sub">{plural(r.nearGifts, "gift")}</div>}</td><td style={{ whiteSpace: "nowrap" }}>{r.last || "—"}</td></tr>)}</tbody></table></div></div>}
        <Pager offset={d.offset} size={100} total={d.total} onGo={setOff} />
        <div className="tx-note">Contracts are the state’s list of contracts now on file, and their amounts are the most each can pay. “Paid by the state” is what the state checkbook shows was paid{book?.from ? `, for fiscal years ${book.from} to ${book.to}` : ""} (a fiscal year runs July to June); it leaves out payments under ${fmtNum(book?.min || 1000)} dollars in a year and names that read as a person’s. A company with many contracts has one starting near almost any date, so a nearby gift says little there. Gifts are to state candidates’ own accounts and to politicians’ own PACs, parties and caucuses; a company’s staff paying into its own PAC is not counted. Employees are people who wrote that employer on a campaign report, and may have given for reasons that have nothing to do with it. <button className="tx-linkbtn" onClick={csv}>CSV</button></div>
      </>}
    </>
  );
}

// =============================================================================================
//  Names to check
// =============================================================================================
function Names({ onChanged }) {
  const [view, setView] = useState("open"), [level, setLevel] = useState("same"), [q, setQ] = useState(""), [off, setOff] = useState(0), [busy, setBusy] = useState(false), [err2, setErr] = useState(null), [last, setLast] = useState(null);
  const { d, err, reload } = useGet(`/api/tn/paid/names?${qs({ q, level, offset: off || "" })}`);
  const decide = async (org, payee, decision, text) => { setBusy(true); setErr(null); try { await post("/api/tn/paid/link", { org, payee, decision }); setLast(decision === "undo" ? { text } : { text, org, payee }); reload(); onChanged?.(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const [a, setA] = useState(""), [b, setB] = useState(""), [pickA, setPickA] = useState(null), [pickB, setPickB] = useState(null);
  const fa = useGet(a.length > 1 && !pickA ? `/api/tn/paid/find?${qs({ q: a })}` : null).d, fb = useGet(b.length > 1 && !pickB ? `/api/tn/paid/find?${qs({ q: b })}` : null).d;
  const given = (x) => [x.self ? `${fmtUSD(x.self)} from the company or its PAC` : "", x.staff ? `${fmtUSD(x.staff)} from ${plural(x.people, "employee")}` : ""].filter(Boolean).join(", ");
  const state = (m) => [m.contracts ? `${plural(m.contracts, "contract")}, up to ${fmtUSDshort(m.contractTotal)}` : "", m.incentives ? `${plural(m.incentives, "grant")}${m.incentiveTotal ? `, ${fmtUSDshort(m.incentiveTotal)}` : ""}` : ""].filter(Boolean).join("; ");
  return (
    <>
      <div className="tx-panel"><div style={row}>
        <Seg label="Which" value={view} onChange={setView} options={[["open", `Waiting${d ? ` (${fmtNum(d.counts.same + d.counts.start)})` : ""}`], ["done", `Decided${d ? ` (${fmtNum(d.decided.length)})` : ""}`]]} />
        {view === "open" && <Seg label="How alike" value={level} onChange={(v) => { setLevel(v); setOff(0); }} options={[["same", `Same name, written differently${d ? ` (${fmtNum(d.counts.same)})` : ""}`], ["start", `Same beginning${d ? ` (${fmtNum(d.counts.start)})` : ""}`]]} />}
        {view === "open" && <input style={{ ...inputStyle, width: 200 }} value={q} onChange={(e) => { setQ(e.target.value); setOff(0); }} placeholder="Name" aria-label="Name" />}
      </div>
      <div className="tx-note">These donors or employers may be a company the state pays, but their names are not identical. Nothing is counted until you approve it. Approving two of the state’s names for one donor joins them into one company.</div></div>
      {(err || err2) && <div className="fec-error" role="alert">{err || err2}</div>}
      {last && <div className="tx-note" role="status">{last.text} {last.org && <button className="tx-linkbtn" disabled={busy} onClick={() => decide(last.org, last.payee, "undo", "Undone.")}>Undo</button>}</div>}
      {view === "open" && d && <div className="tx-panel" style={{ padding: 0 }}>
        {!d.items.length && <div className="fec-empty">Nothing waiting here.</div>}
        {d.items.map((s) => <div key={s.key} style={{ padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
          <div><b style={{ fontWeight: 600 }}>{s.name}</b> <span className="sub">· gave state candidates {given(s)}{s.already ? ` · already counted with ${s.already}` : ""}</span></div>
          {s.matches.map((m) => <div key={m.key} style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap", margin: "8px 0 0 10px", paddingLeft: 10, borderLeft: `3px solid ${m.same ? "var(--olive)" : "var(--line)"}` }}>
            <div style={{ minWidth: 0, flex: 1 }}>{m.name}<div className="sub">{state(m)}</div></div>
            <span style={{ display: "flex", gap: 6 }}><button className="fec-btn sm" disabled={busy} onClick={() => decide(s.key, m.key, "same", `${s.name} now counts as ${m.name}.`)}>Same company</button><button className="fec-btn ghost sm" disabled={busy} onClick={() => decide(s.key, m.key, "different", `${s.name} ruled out as ${m.name}.`)}>Not the same</button></span></div>)}
        </div>)}
      </div>}
      {view === "open" && d && <Pager offset={d.offset} size={40} total={d.total} onGo={setOff} />}
      {view === "open" && <div className="tx-panel"><h3>Join two names yourself</h3><div className="sub">For names nothing connects, such as AT&amp;T and BellSouth.</div>
        <div className="tx-cols">
          {[["A donor or employer", a, setA, pickA, setPickA, fa?.orgs, (o) => given({ ...o })], ["A name on the state’s lists", b, setB, pickB, setPickB, fb?.payees, state]].map(([label, v, setV, pick, setPick, list, text]) => <div key={label}>
            <label className="sub">{label}<input style={{ ...inputStyle, width: "100%", marginTop: 4 }} value={pick ? pick.name : v} onChange={(e) => { setPick(null); setV(e.target.value); }} /></label>
            {!pick && (list || []).map((o) => <div key={o.key} style={{ marginTop: 4 }}><button className="tx-linkbtn" onClick={() => setPick(o)}>{o.name}</button> <span className="sub">{text(o)}</span></div>)}
          </div>)}
        </div>
        <button className="fec-btn sm" style={{ marginTop: 10 }} disabled={!pickA || !pickB || busy} onClick={() => decide(pickA.key, pickB.key, "same", `${pickA.name} now counts as ${pickB.name}.`).then(() => { setPickA(null); setPickB(null); setA(""); setB(""); })}>Same company</button></div>}
      {view === "done" && d && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>{!d.decided.length ? <div className="fec-empty">No decisions yet.</div> : <div className="fec-table-wrap"><table className="fec-table"><tbody>
        {d.decided.map((x) => <tr key={`${x.org}${x.payee}`}><td>{x.orgName}</td><td>{x.decision === "same" ? "is" : "is not"} {x.payeeName}</td><td className="sub">{timeAgo(x.at)}</td><td style={{ textAlign: "right" }}><button className="fec-btn ghost sm" disabled={busy} onClick={() => decide(x.org, x.payee, "undo", "Undone.")}>Undo</button></td></tr>)}</tbody></table></div>}</div>}
    </>
  );
}

// =============================================================================================
//  Bills and votes
// =============================================================================================
const VOTE = { 1: ["Yes", "var(--olive)"], 2: ["No", "var(--warn)"], 3: ["Not voting", "var(--muted)"], 4: ["Absent", "var(--muted)"] };
const chamberName = (c) => (/^S/i.test(c || "") ? "Senate" : /^H/i.test(c || "") ? "House" : c);
const CAUTION = "With every bill included, most gifts fall near some vote by coincidence. State law limits what legislators can raise during the session, so gifts bunch up just before it starts and after it ends. A gift near a vote is not evidence that one led to the other.";

function Loader({ s, onLoad, err }) {
  if (!s) return null;
  if (!s.key && !s.sessions.length) return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)" }}><h3 style={{ marginTop: 0 }}>Bill votes need a free LegiScan key</h3>
      <p style={{ fontSize: 14, margin: "6px 0" }}>LegiScan publishes every Tennessee bill, roll call and member as one file per session. The legislature’s own site asks automated tools to stay off it, so the app does not copy votes from there.</p>
      <ol style={{ fontSize: 14, margin: "6px 0 0 18px", lineHeight: 1.7 }}><li>Register at <a className="fec-extlink" href="https://legiscan.com/legiscan" target="_blank" rel="noopener noreferrer">legiscan.com/legiscan ↗</a> for a free public key.</li><li>Put it in the app’s <code>.env</code> file as <code>LEGISCAN_API_KEY=</code>.</li><li>Run <code>docker compose up -d</code>. Every session then loads by itself, and changes are picked up each Sunday, when LegiScan remakes its files.</li></ol></div>);
  const day = (t) => new Date(t).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }), used = `${fmtNum(s.used)} of LegiScan’s ${fmtNum(s.limit)} monthly requests used`;
  return <div className="tx-note">{s.running ? <><span className="fec-spin" /> Reading {s.session}{s.total ? `: ${fmtNum(s.done)} of ${fmtNum(s.total)} files` : ""}. </> : null}
    {s.sessions.length > 0 && <>{plural(s.sessions.length, "session")}, {fmtNum(s.sessions.reduce((a, x) => a + x.bills, 0))} bills and {fmtNum(s.sessions.reduce((a, x) => a + x.rolls, 0))} roll calls on file{s.checkedAt ? `, checked ${timeAgo(s.checkedAt)}` : ""}. {fmtNum(s.matched)} of {fmtNum(s.members)} members have a state account the app has read; the rest, mostly former members, show no gifts. </>}
    {s.key && !s.running && s.waiting && !(s.askAt > Date.now()) && <button className="tx-linkbtn" onClick={onLoad}>{s.sessions.length ? "Load the latest votes" : "Load every session now"}</button>}
    {s.key && !s.running && !s.waiting && <>LegiScan remakes its files on Sundays, so the next check is {day(s.next)}; {used}. </>}{s.key && (s.running || s.waiting) && ` ${used}. `}
    {s.sessions.length > 0 && <>Bills, votes and members: <a className="fec-extlink" href="https://legiscan.com" target="_blank" rel="noopener noreferrer">LegiScan ↗</a>, <a className="fec-extlink" href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0 ↗</a>.</>}
    {(err || s.error) && <div className="fec-error" role="alert">{err || s.error}</div>}</div>;
}

function Bill({ pick, days, onDays, onClose, onOpenDonor, onDonorVotes, onCompany }) {
  const [roll, setRoll] = useState(pick.roll || null), [only, setOnly] = useState(""), [q, setQ] = useState(""), [side, setSide] = useState("donors");
  useEffect(() => { setRoll(pick.roll || null); }, [pick.id, pick.roll]);
  const { d, err } = useGet(`/api/tn/votes/bill?${qs({ id: pick.id, roll, days, only, q })}`), ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [pick.id]);
  const r = d?.rolls.find((x) => x.id === d.roll), per = (t) => (t.matched ? fmtUSD((t.before + t.after) / t.matched) : "—");
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)", scrollMarginTop: 80 }} ref={ref}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}><h3 style={{ margin: 0 }}>{d ? `${d.number}${d.same.length ? ` / ${d.same.join(", ")}` : ""}` : "Bill"}</h3><button className="fec-btn ghost sm" onClick={onClose}>Close</button></div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin">Reading the votes and the gifts around them</span>}
      {d && <>
        <p style={{ margin: "6px 0", fontSize: 14 }}>{d.descr || d.title}</p>
        <div className="sub">{d.session}{d.subjects.length ? ` · ${d.subjects.join(", ")}` : ""}{d.stateLink ? <> · <a className="fec-extlink" href={d.stateLink} target="_blank" rel="noopener noreferrer">State’s bill page ↗</a></> : null}{d.url ? <> · <a className="fec-extlink" href={d.url} target="_blank" rel="noopener noreferrer">LegiScan ↗</a></> : null}</div>
        {!d.rolls.length ? <div className="fec-empty">No recorded vote.</div> : <>
          <div style={{ ...row, marginTop: 12 }}><label className="sub" style={{ display: "inline-flex", gap: 6, alignItems: "center", minWidth: 0 }}>Vote <select style={{ ...inputStyle, maxWidth: 460 }} value={d.roll} onChange={(e) => setRoll(Number(e.target.value))}>{d.rolls.map((x) => <option key={x.id} value={x.id}>{x.date} · {x.yea}–{x.nay} · {x.descr.slice(0, 90)}{x.deciding ? " (final floor vote)" : ""}</option>)}</select></label><Days value={days} onChange={onDays} what="the vote" /></div>
          <div className="tx-cols" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
            {[["yea", "Voted yes"], ["nay", "Voted no"]].map(([k, l]) => <div key={k} className="tx-kpi"><span>{l}: {plural(d.totals[k].members, "member")}</span><b>{fmtUSD(d.totals[k].before + d.totals[k].after)}</b><small>{fmtUSD(d.totals[k].before)} in the {d.days} days before, {fmtUSD(d.totals[k].after)} after · {per(d.totals[k])} a member{d.totals[k].matched < d.totals[k].members ? ` (${d.totals[k].matched} with an account on file)` : ""}</small></div>)}
          </div>
          <div style={{ ...row, marginTop: 12 }}>
            <Seg label="Show" value={side} onChange={setSide} options={[["donors", "Who gave"], ["members", "How each member voted"]]} />
            {side === "donors" && <><select style={inputStyle} value={only} onChange={(e) => setOnly(e.target.value)} aria-label="Which donors"><option value="">Every donor ({fmtNum(d.donorCount)})</option><option value="orgs">Companies and PACs</option><option value="paid">Linked to a company the state pays</option><option value="lobbies">Employer lobbies the state</option></select><input style={{ ...inputStyle, width: 190 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Donor or employer" aria-label="Donor or employer" /></>}
          </div>
          {side === "donors" && <div className="fec-table-wrap" style={{ marginTop: 8, maxHeight: 620, overflowY: "auto" }}><table className="fec-table">
            <thead><tr><th>Donor</th><th style={{ textAlign: "right" }}>Before</th><th style={{ textAlign: "right" }}>After</th><th style={{ textAlign: "right" }}>To members voting yes</th><th style={{ textAlign: "right" }}>To members voting no</th><th>Closest gift</th></tr></thead>
            <tbody>{d.donors.map((x, i) => <tr key={i}><td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => onOpenDonor?.(x.name)}>{x.name}</button>{x.paid && <button className="tx-pill" style={{ marginLeft: 6, background: "none", cursor: "pointer" }} onClick={() => onCompany(x.paid.key)} title={x.paid.name}>paid by the state</button>}{x.lobbies && <span className="tx-pill" style={{ marginLeft: 6 }} title="This company or employer is on the state lobbying roster">lobbies</span>}<div className="sub">{x.employer}{x.employer ? " · " : ""}<button className="tx-linkbtn" onClick={() => onDonorVotes(x.self && x.okey ? { org: x.okey, name: x.name } : { dk: x.dk, name: x.name })}>other votes</button></div></td>
              <td style={num}>{x.before ? fmtUSD(x.before) : "—"}</td><td style={num}>{x.after ? fmtUSD(x.after) : "—"}</td><td style={num}>{x.yea ? fmtUSD(x.yea) : "—"}{x.yeaN > 0 && <div className="sub">{plural(x.yeaN, "member")}</div>}</td><td style={num}>{x.nay ? fmtUSD(x.nay) : "—"}{x.nayN > 0 && <div className="sub">{plural(x.nayN, "member")}</div>}</td><td className="sub" style={{ whiteSpace: "nowrap" }}>{apart(-x.closest, "the vote")}</td></tr>)}</tbody></table>
            {!d.donors.length && <div className="fec-empty">No donor matches.</div>}{d.shown > d.donors.length && <div className="tx-note">The largest {d.donors.length} of {fmtNum(d.shown)} are listed.</div>}</div>}
          {side === "members" && <div className="fec-table-wrap" style={{ marginTop: 8, maxHeight: 620, overflowY: "auto" }}><table className="fec-table">
            <thead><tr><th>Member</th><th>Vote</th><th style={{ textAlign: "right" }}>Received before</th><th style={{ textAlign: "right" }}>Received after</th><th style={{ textAlign: "right" }}>Gifts</th></tr></thead>
            <tbody>{[...d.members].sort((x, y) => x.vote - y.vote || y.before + y.after - x.before - x.after).map((m) => <tr key={m.id}><td>{m.name} {partyPill(m.party)} <span className="sub">{seatOf(m.district)}</span></td><td style={{ color: VOTE[m.vote]?.[1] }}>{VOTE[m.vote]?.[0]}</td>{m.rids.length ? <><td style={num}>{m.before ? fmtUSD(m.before) : "—"}</td><td style={num}>{m.after ? fmtUSD(m.after) : "—"}</td><td style={num}>{m.gifts || "—"}</td></> : <td colSpan={3} className="sub">no state account on file</td>}</tr>)}</tbody></table></div>}
          <div className="tx-note">{r ? `${chamberName(r.chamber)}, ${r.date}. ` : ""}Gifts on the day of the vote count as after it. {CAUTION}</div>
        </>}
      </>}
    </div>
  );
}

function DonorVotes({ who, days, onDays, onClose, onBill }) {
  const [hard, setHard] = useState(true), [q, setQ] = useState("");
  const { d, err } = useGet(`/api/tn/votes/donor?${qs({ dk: who.dk, org: who.org, rid: who.rid, days, contested: hard ? "1" : "", q })}`), ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [who]);
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)", scrollMarginTop: 80 }} ref={ref}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}><h3 style={{ margin: 0 }}>{d?.name || who.name}: gifts to legislators and their votes</h3><button className="fec-btn ghost sm" onClick={onClose}>Close</button></div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin">Comparing the gifts with the votes</span>}
      {d && <>
        <div className="sub" style={{ marginTop: 4 }}>{d.gifts ? <>{fmtUSD(d.total)} in {plural(d.gifts, "gift")} to {plural(d.recipients.length, "member")}: {d.recipients.slice(0, 8).map((r) => `${r.name} ${fmtUSD(r.total)}`).join(", ")}{d.recipients.length > 8 ? ` and ${d.recipients.length - 8} more` : ""}</> : "No gift on file to anyone who has voted on a bill."}</div>
        <div style={{ ...row, marginTop: 10 }}><Days value={days} onChange={onDays} what="the vote" /><label className="sub"><input type="checkbox" checked={hard} onChange={(e) => setHard(e.target.checked)} /> Only contested votes</label><input style={{ ...inputStyle, width: 190 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Subject or bill" aria-label="Subject or bill" /><span className="sub">{plural(d.votes, "vote")}</span></div>
        <div className="fec-table-wrap" style={{ marginTop: 8, maxHeight: 620, overflowY: "auto" }}><table className="fec-table">
          <thead><tr><th>Bill</th><th>Vote</th><th style={{ textAlign: "right" }}>Before</th><th style={{ textAlign: "right" }}>After</th><th style={{ textAlign: "right" }}>To members voting yes</th><th style={{ textAlign: "right" }}>To members voting no</th></tr></thead>
          <tbody>{d.rows.map((r) => <tr key={r.roll}><td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => onBill({ id: r.bill, roll: r.roll })}>{r.number}</button><div className="sub">{r.title}</div></td><td style={{ whiteSpace: "nowrap" }}>{chamberName(r.chamber)} {r.yeas}–{r.nays}<div className="sub">{r.date}</div></td><td style={num}>{r.before ? fmtUSD(r.before) : "—"}</td><td style={num}>{r.after ? fmtUSD(r.after) : "—"}</td><td style={num}>{r.yea ? fmtUSD(r.yea) : "—"}{r.yeaN > 0 && <div className="sub">{plural(r.yeaN, "member")}</div>}</td><td style={num}>{r.nay ? fmtUSD(r.nay) : "—"}{r.nayN > 0 && <div className="sub">{plural(r.nayN, "member")}</div>}</td></tr>)}</tbody></table></div>
        <div className="tx-note">{d.votes > d.rows.length ? `The ${d.rows.length} with the most money are listed. ` : ""}{CAUTION}</div>
      </>}
    </div>
  );
}

function Bills({ seed, onOpenDonor, onCompany }) {
  const status = useGet("/api/tn/votes/status"), s = status.d, [err2, setErr] = useState(null);
  const [f, setF] = useState({ q: "", session: "", subject: "", contested: "1", sort: "date", days: 90 }), [off, setOff] = useState(0), [pick, setPick] = useState(seed?.bill ? { id: seed.bill } : null), [who, setWho] = useState(seed?.votes || null);
  useEffect(() => { if (seed?.t) { setWho(seed.votes || null); setPick(seed.bill ? { id: seed.bill } : null); } }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { go({ view: "tennessee", sub: "paid", tab: "bills", ...(pick ? { bill: pick.id } : who ? { dk: who.dk, org: who.org, rid: who.rid, name: who.name } : {}) }); }, [pick, who]);
  useEffect(() => { if (!s?.running) return undefined; const t = setInterval(status.reload, 4000); return () => clearInterval(t); }, [s?.running, status.reload]);
  const ready = s?.sessions?.some((x) => x.rolls > 0), set = (k) => (v) => { setF((x) => ({ ...x, [k]: v, ...(k === "session" ? { subject: "" } : {}) })); setOff(0); };
  const { d, err, busy } = useGet(ready ? `/api/tn/votes/bills?${qs({ ...f, offset: off || "", n: s.sessions.length })}` : null);
  const loadVotes = async () => { setErr(null); try { await post("/api/tn/votes/load"); status.reload(); } catch (e) { setErr(e.message); } };
  return (
    <>
      {status.err && <div className="fec-error" role="alert">{status.err}</div>}
      <Loader s={s} onLoad={loadVotes} err={err2} />
      {who && ready && <DonorVotes who={who} days={f.days} onDays={set("days")} onClose={() => setWho(null)} onBill={setPick} />}
      {pick && <Bill pick={pick} days={f.days} onDays={set("days")} onClose={() => setPick(null)} onOpenDonor={onOpenDonor} onDonorVotes={setWho} onCompany={onCompany} />}
      {ready && <>
        <div className="tx-panel"><div style={row}>
          <input style={{ ...inputStyle, width: 240 }} value={f.q} onChange={(e) => set("q")(e.target.value)} placeholder="Bill number or words" aria-label="Bill number or words" />
          <select style={{ ...inputStyle, maxWidth: 260 }} value={f.session || d?.session || ""} onChange={(e) => set("session")(e.target.value)} aria-label="Session">{s.sessions.filter((x) => x.rolls).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <select style={{ ...inputStyle, maxWidth: 240 }} value={f.subject} onChange={(e) => set("subject")(e.target.value)} aria-label="Subject"><option value="">Every subject</option>{(d?.subjects || []).map((x) => <option key={x.name} value={x.name}>{x.name} ({x.n})</option>)}</select>
          <select style={inputStyle} value={f.sort} onChange={(e) => set("sort")(e.target.value)} aria-label="Sort"><option value="date">Latest vote</option><option value="nay">Most votes against</option><option value="paid">Most from companies the state pays</option><option value="before">Most given before</option><option value="after">Most given after</option></select>
        </div><div style={{ ...row, marginTop: 10 }}><Seg label="Votes" value={f.contested} onChange={set("contested")} options={[["1", `Contested${d ? ` (${fmtNum(d.contested)})` : ""}`], ["", `Every bill${d ? ` (${fmtNum(d.all)})` : ""}`]]} /><Days value={f.days} onChange={set("days")} what="the vote" />{busy && <span className="fec-spin" />}</div></div>
        {err && <div className="fec-error" role="alert">{err}</div>}
        {d?.without && <div className="tx-note">LegiScan has almost no {d.without} floor votes for this session.</div>}
        {d && !d.rows.length && <div className="fec-empty">No bill matches.</div>}
        {d?.rows.length > 0 && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table">
          <thead><tr><th>Bill</th><th>Final floor votes</th><th style={{ textAlign: "right" }}>Voting members received before</th><th style={{ textAlign: "right" }}>After</th><th style={{ textAlign: "right" }}>From companies the state pays</th></tr></thead>
          <tbody>{d.rows.map((r) => <tr key={r.id}><td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => setPick({ id: r.id })}>{r.number}</button><div className="sub">{r.title}</div></td><td style={{ whiteSpace: "nowrap" }}>{r.votes.map((v) => <div key={v.roll}>{chamberName(v.chamber)} {v.yea}–{v.nay} <span className="sub">{v.date}</span></div>)}</td><td style={num}>{fmtUSD(r.before)}</td><td style={num}>{fmtUSD(r.after)}</td><td style={num}>{fmtUSD(r.paidBefore + r.paidAfter)}</td></tr>)}</tbody></table></div></div>}
        {d && <Pager offset={d.offset} size={60} total={d.total} onGo={setOff} />}
        <div className="tx-note">Contested means at least 5 votes and a tenth of the total were against. A bill both chambers voted on adds up both. {CAUTION}</div>
      </>}
    </>
  );
}

export default function StateMoney({ seed, onOpenDonor }) {
  const wants = (s) => (s?.votes || s?.bill ? "bills" : ["names", "bills"].includes(s?.tab) ? s.tab : "companies");
  const [view, setView] = useState(wants(seed)), [to, setTo] = useState(seed), [n, setN] = useState(0);
  useEffect(() => { if (seed?.t) { setTo(seed); setView(wants(seed)); } }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const tab = (v) => { setTo(null); setView(v); go({ view: "tennessee", sub: "paid", tab: v === "companies" ? "" : v }); };
  const company = (key) => { setTo({ company: key, t: Date.now() }); setView("companies"); };
  return (
    <>
      <p className="tx-lede">Donors beside <b>state money</b>: companies with state contracts or grants whose PACs and employees give to state candidates, and the gifts legislators received around <b>each bill they voted on</b>. Facts and dates only.</p>
      <div className="tx-subnav" role="tablist" aria-label="Donors and state money views" style={{ display: "inline-flex" }}>
        {[["companies", "Companies the state pays"], ["names", "Names to check"], ["bills", "Bills and votes"]].map(([id, l]) => <button key={id} role="tab" aria-selected={view === id} onClick={() => tab(id)}>{l}</button>)}
      </div>
      {view === "companies" && <Companies key={n} seed={to} onOpenDonor={onOpenDonor} onNames={() => tab("names")} />}
      {view === "names" && <Names onChanged={() => setN((x) => x + 1)} />}
      {view === "bills" && <Bills seed={to} onOpenDonor={onOpenDonor} onCompany={company} />}
    </>
  );
}
