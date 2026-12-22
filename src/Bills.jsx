// The bill tracker: follow a Tennessee bill and see where it stands, who sponsors it, each step and vote,
// and beside that who funds its sponsors and which of those funders employ lobbyists.
// Bills come from LegiScan's weekly files, and while a session sits from its daily list (server/bills.js).
import { useEffect, useRef, useState } from "react";
import { fmtUSD, fmtNum, timeAgo, getJSON } from "./lib.js";
import { post, qs, inputStyle, row, num, Seg, Pager, plural, partyPill, useGet } from "./parts.jsx";
import { go } from "./route.js";

const house = (c) => (c === "S" ? "Senate" : c === "H" ? "House" : "");
const day = (s) => (s ? new Date(`${s}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");
const when = (t) => (t ? new Date(t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not yet");

// who lobbies for one funder: its registered lobbyists, asked for only when the reader opens it
function Lobbyists({ employer }) {
  const [d, setD] = useState(null), [err, setErr] = useState(null);
  useEffect(() => { let live = true; getJSON(`/api/tn/lobby/employer/${employer.id}`).then((x) => live && setD(x)).catch((e) => live && setErr(e.message)); return () => { live = false; }; }, [employer.id]);
  if (err) return <div className="sub">{err}</div>;
  if (!d) return <span className="fec-spin">Asking the Ethics Commission’s lobbyist list</span>;
  const y = d.years?.[0];
  return <div className="sub" style={{ marginTop: 4 }}>{y ? <>Registered to lobby for {employer.name}{y.year ? ` in ${y.year}` : ""}: <span style={{ color: "var(--bone)" }}>{y.items.map((x) => x.name).join(" · ")}</span> </> : "No lobbyist is listed for it. "}<a className="fec-extlink" href={d.url} target="_blank" rel="noopener noreferrer">its registration ↗</a></div>;
}

function Bill({ id, onClose, onChanged, onCandidate, onOpenDonor, onVotes, onPick }) {
  const [who, setWho] = useState("primary"), [open, setOpen] = useState(null), [all, setAll] = useState(false);
  const { d, err, reload } = useGet(`/api/tn/bills/bill?${qs({ id, who: who === "all" ? "all" : "" })}`), ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); setOpen(null); setAll(false); }, [id]);
  const follow = async () => { await post("/api/tn/bills/follow", { id, on: !d.followed }); reload(); onChanged?.(); };
  const steps = d ? [...d.history].reverse() : [];
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)", scrollMarginTop: 80 }} ref={ref}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>{d ? d.number : "Bill"}{d?.same.length > 0 && <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}> · companion {d.same.map((x) => (x.id ? <button key={x.number} className="tx-linkbtn" onClick={() => onPick(x.id)}>{x.number}</button> : x.number))}</span>}</h3>
        <span style={row}>
          {d && <button className="fec-btn sm" aria-pressed={d.followed} onClick={follow} title={d.followed ? "Stop following this bill" : "Each new step then shows here, under the bell and in the weekly brief"}>{d.followed ? "★ Following" : "☆ Follow this bill"}</button>}
          <button className="fec-btn ghost sm" onClick={onClose}>Close</button>
        </span>
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin">Reading the bill</span>}
      {d && <>
        <p style={{ margin: "6px 0", fontSize: 14 }}>{d.descr || d.title}</p>
        <div className="sub">{d.session}{d.subjects.length ? ` · ${d.subjects.join(", ")}` : ""}
          {d.stateLink && <> · <a className="fec-extlink" href={d.stateLink} target="_blank" rel="noopener noreferrer">the General Assembly’s page ↗</a></>}
          {d.url && <> · <a className="fec-extlink" href={d.url} target="_blank" rel="noopener noreferrer">on LegiScan ↗</a></>}</div>
        <div className="tx-kpis">
          <div className="tx-kpi"><span>Where it stands</span><b style={{ fontSize: 16 }}>{d.statusText || "Filed"}</b><small>{d.statusDate ? `since ${day(d.statusDate)}` : ""}</small></div>
          <div className="tx-kpi"><span>Committee</span><b style={{ fontSize: 16 }}>{d.committee || "None yet"}</b></div>
          <div className="tx-kpi"><span>Latest step</span><b style={{ fontSize: 14, fontFamily: "var(--font-ui)", fontWeight: 600 }}>{d.lastAction || "—"}</b><small>{d.lastActionDate ? day(d.lastActionDate) : ""}</small></div>
          <div className="tx-kpi"><span>Recorded votes</span><b>{fmtNum(d.rolls.length)}</b></div>
        </div>
        {d.listed && <div className="tx-note">This bill came from LegiScan’s daily list, which names no sponsors. They arrive with the next weekly file, or within a day once you follow it.</div>}
        {d.moves.length > 0 && <div className="tx-note"><b>Moves since you followed it</b><ul style={{ paddingLeft: 18, margin: "4px 0 0" }}>{d.moves.map((m, i) => <li key={i}>{day(m.date)} · {house(m.chamber)}: {m.action}</li>)}</ul></div>}

        <h4 style={{ margin: "16px 0 4px" }}>Sponsors <span className="sub" style={{ fontWeight: 400 }}>· money to each one’s own state accounts since {day(d.fundersFrom)}</span></h4>
        {!d.sponsors.length ? <div className="fec-empty">No sponsor is on file yet.</div> : (
          <div className="fec-table-wrap"><table className="fec-table">
            <thead><tr><th>Member</th><th>Seat</th><th>Role on the bill</th><th className="amt">Raised</th><th>Largest givers</th></tr></thead>
            <tbody>{(all ? d.sponsors : d.sponsors.slice(0, 12)).map((x) => (
              <tr key={x.id}>
                <td>{x.candidate ? <button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => onCandidate?.(x.candidate)} title="Open this member’s money page">{x.name}</button> : <b>{x.name}</b>} {partyPill(x.party)}</td>
                <td>{x.district || "—"}</td><td>{x.kind === "primary" ? "Sponsor" : "Co-sponsor"}</td>
                <td className="amt">{x.raised == null ? <span className="sub" title="Open “everyone who signed on” to add co-sponsors">—</span> : x.accounts.length ? fmtUSD(x.raised) : <span className="sub" title="No state account could be matched to this member by name and seat">no account matched</span>}</td>
                <td className="sub">{x.top.map((t) => `${t.name} ${fmtUSD(t.total)}`).join(" · ")}</td>
              </tr>))}</tbody>
          </table></div>)}
        {d.sponsors.length > 12 && !all && <button className="fec-btn ghost sm" style={{ marginTop: 6 }} onClick={() => setAll(true)}>Show all {fmtNum(d.sponsors.length)} sponsors</button>}

        <div style={{ ...row, margin: "16px 0 4px", justifyContent: "space-between" }}>
          <h4 style={{ margin: 0 }}>Who funds {who === "all" ? "everyone who signed on" : "the sponsors"} <span className="sub" style={{ fontWeight: 400 }}>· {plural(d.fundersOf, "member")}, {fmtNum(d.funderCount)} donors</span></h4>
          <Seg label="Whose money" value={who} onChange={setWho} options={[["primary", "The sponsors"], ["all", "Everyone who signed on"]]} />
        </div>
        {!d.indexReady ? <div className="tx-note">The index of state gifts is being built. This part fills in within a couple of minutes.</div>
          : !d.funders?.length ? <div className="fec-empty">No gift to these members’ state accounts is on file since {day(d.fundersFrom)}.</div> : <>
            <div className="fec-table-wrap" style={{ maxHeight: 560, overflowY: "auto" }}><table className="fec-table">
              <thead><tr><th>Donor</th><th className="amt">Gave</th><th style={{ textAlign: "right" }}>Gifts</th><th style={{ textAlign: "right" }}>To how many of them</th><th>Lobbying</th></tr></thead>
              <tbody>{d.funders.map((x, i) => (
                <tr key={i}>
                  <td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => onOpenDonor?.(x.name)}>{x.name}</button>{!x.self && x.employer ? <div className="sub">{x.employer}</div> : null}{x.paid && <div className="sub">paid by the state</div>}</td>
                  <td className="amt">{fmtUSD(x.total)}</td><td style={num}>{fmtNum(x.gifts)}</td><td style={num}>{fmtNum(x.to)}</td>
                  <td>
                    {x.lobbies && <><button className="tx-linkbtn" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>employs lobbyists{d.lobbyYear ? ` (${d.lobbyYear})` : ""} {open === i ? "▾" : "▸"}</button>{open === i && <Lobbyists employer={x.lobbies} />}</>}
                    {x.lobbyist && <span className="sub" title="Only the name matches. It may be another person with the same name.">possible: same name as registered lobbyist {x.lobbyist.name}</span>}
                    {!x.lobbies && !x.lobbyist && <span className="sub">—</span>}
                  </td>
                </tr>))}</tbody>
            </table></div>
            <div className="sub" style={{ marginTop: 6 }}>Money to the members’ own state accounts, from their filed reports. Giving to a sponsor is not proof of anything about the bill; nothing here is scored. “Employs lobbyists” means the donor is on the Ethics Commission’s list of lobbyist employers; the list does not say which bills they lobby on.{d.funderCount > d.funders.length ? ` The largest ${d.funders.length} of ${fmtNum(d.funderCount)} donors are listed.` : ""}</div>
          </>}

        <div className="tx-cols">
          <div>
            <h4 style={{ margin: "0 0 4px" }}>Steps <span className="sub" style={{ fontWeight: 400 }}>· newest first</span></h4>
            {!steps.length ? <div className="fec-empty">No step is on file yet.</div> : <ul style={{ listStyle: "none", padding: 0, margin: 0, maxHeight: 420, overflowY: "auto" }}>{steps.map((h, i) => <li key={i} style={{ padding: "5px 0", borderBottom: "1px solid var(--line-soft)", fontSize: 13 }}><span className="sub" style={{ display: "inline-block", minWidth: 96 }}>{day(h.date)}</span><span className="sub">{house(h.chamber)} </span><span style={h.major ? { fontWeight: 600, color: "var(--bone)" } : undefined}>{h.action}</span></li>)}</ul>}
          </div>
          <div>
            <h4 style={{ margin: "0 0 4px" }}>Committees it was sent to</h4>
            {!d.referrals.length ? <div className="fec-empty">None yet.</div> : <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>{d.referrals.map((r, i) => <li key={i} style={{ padding: "5px 0", borderBottom: "1px solid var(--line-soft)", fontSize: 13 }}><span className="sub" style={{ display: "inline-block", minWidth: 96 }}>{day(r.date)}</span>{house(r.chamber)} {r.name}</li>)}</ul>}
            <h4 style={{ margin: "14px 0 4px" }}>Votes</h4>
            {!d.rolls.length ? <div className="fec-empty">No recorded vote yet.</div> : <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>{d.rolls.map((r) => <li key={r.id} style={{ padding: "5px 0", borderBottom: "1px solid var(--line-soft)", fontSize: 13 }}><span className="sub" style={{ display: "inline-block", minWidth: 96 }}>{day(r.date)}</span>{house(r.chamber)} · {r.yea} yes, {r.nay} no{r.passed ? " · passed" : " · failed"}<div className="sub">{r.descr} · <button className="tx-linkbtn" onClick={() => onVotes?.(d.id, r.id)}>how each member voted, and gifts around it</button></div></li>)}</ul>}
          </div>
        </div>
      </>}
    </div>
  );
}

const Rows = ({ rows, onPick, onFollow, withSession }) => (
  <div className="fec-table-wrap"><table className="fec-table">
    <thead><tr><th>Bill</th><th>What it does</th><th>Sponsor</th><th>Where it stands</th><th>Latest step</th><th></th></tr></thead>
    <tbody>{rows.map((r) => (
      <tr key={r.id}>
        <td style={{ whiteSpace: "nowrap" }}><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => onPick(r.id)}>{r.number}</button>{withSession && <div className="sub">{r.session}</div>}</td>
        <td style={{ maxWidth: 420 }}>{String(r.title || "").slice(0, 220)}{r.moves?.length > 0 && <div style={{ color: "var(--brass)", fontSize: 12, marginTop: 2 }}>{plural(r.moves.length, "new step")}: {r.moves[0].action}</div>}</td>
        <td>{r.sponsors.length ? r.sponsors.map((s) => <div key={s.id}>{s.name} {partyPill(s.party)}</div>) : <span className="sub">{r.listed ? "with the weekly file" : "—"}</span>}{r.cosponsors > 0 && <div className="sub">+ {r.cosponsors} co-sponsors</div>}</td>
        <td>{r.statusText || "Filed"}{r.committee && <div className="sub">{r.committee}</div>}</td>
        <td>{r.lastAction || "—"}<div className="sub">{day(r.lastActionDate || r.statusDate)}{r.votes > 0 ? ` · ${plural(r.votes, "vote")}` : ""}</div></td>
        <td><button className="fec-btn ghost sm" aria-pressed={r.followed} onClick={() => onFollow(r)} title={r.followed ? "Stop following" : "Follow this bill"}>{r.followed ? "★" : "☆ Follow"}</button></td>
      </tr>))}</tbody>
  </table></div>
);

export default function BillTracker({ seed, onCandidate, onOpenDonor, onVotes }) {
  const [f, setF] = useState({ q: "", session: "", committee: "", sort: "", sponsor: "" }), [off, setOff] = useState(0), [pick, setPick] = useState(seed?.bill || null), [said, setSaid] = useState(null), [busy, setBusy] = useState(false);
  const mine = useGet("/api/tn/bills/following"), list = useGet(`/api/tn/bills?${qs({ ...f, offset: off || "" })}`), st = list.d?.status || mine.d?.status;
  useEffect(() => { if (seed?.t) { setPick(seed.bill || null); if (seed.q != null) { setF((x) => ({ ...x, q: seed.q })); setOff(0); } } }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { go({ view: "tennessee", sub: "bills", ...(pick ? { bill: pick } : {}) }); }, [pick]);
  const set = (k) => (v) => { setF((x) => ({ ...x, [k]: v, ...(k === "session" ? { committee: "", sponsor: "" } : {}) })); setOff(0); };
  const again = () => { mine.reload(); list.reload(); };
  const follow = async (r) => { try { await post("/api/tn/bills/follow", { id: r.id, on: !r.followed }); again(); } catch (e) { setSaid(e.message); } };
  const check = async () => { setBusy(true); setSaid("Asking LegiScan for today’s list…"); try { const r = await post("/api/tn/bills/check", {}); setSaid(r.waited ? "Nothing was asked: LegiScan’s list was read within the last hour, no session is sitting, or the weekly file is loading." : `${plural(r.added, "new bill")}, ${plural(r.moved, "move")} on the bills you follow.`); again(); } catch (e) { setSaid(e.message); } finally { setBusy(false); } };
  const daily = async (on) => { try { await post("/api/tn/bills/daily", { on }); again(); } catch (e) { setSaid(e.message); } };
  const seen = async () => { await post("/api/tn/bills/seen", {}); mine.reload(); };
  const moved = (mine.d?.rows || []).filter((r) => r.moves.length).length;
  return (
    <>
      <p className="tx-lede"><b>Bill tracker.</b> Follow a bill to see its sponsors, committee, each step and each vote, beside who funds its sponsors and which of those donors employ lobbyists. Facts and dates only.</p>
      <div className="tx-panel">
        {st && <div className="sub">
          {st.live ? <>The {st.live.name} is the session being watched. </> : "No session is sitting now. "}
          {!st.key ? "No LegiScan key is set, so nothing new is asked for." : <>Its list of bills is read once a day{st.daily.on ? "" : " (switched off)"}: last {when(st.daily.at)}{st.daily.at ? ` (${plural(st.daily.added, "new bill")}, ${plural(st.daily.moved, "move")} on followed bills)` : ""}. The full weekly file was last looked for {st.weekly.checkedAt ? timeAgo(st.weekly.checkedAt) : "never"}{st.weekly.loading ? `, and ${st.weekly.loading} is loading now` : ""}; next after {when(st.weekly.next)}. LegiScan requests this month: {fmtNum(st.used)} of the app’s own limit of {fmtNum(st.cap)}.</>}
          {st.daily.error && <div style={{ color: "var(--warn)" }}>{st.daily.error}</div>}
        </div>}
        <div style={{ ...row, marginTop: 8 }}>
          <button className="fec-btn ghost sm" disabled={busy || !st?.key} onClick={check}>↺ Look for new bills now</button>
          {st?.key && <label className="fec-check"><input type="checkbox" checked={!!st.daily.on} onChange={(e) => daily(e.target.checked)} /> Read the list every day while a session sits</label>}
          {said && <span className="sub" role="status">{said}</span>}
        </div>
      </div>

      {pick && <Bill id={pick} onClose={() => setPick(null)} onChanged={again} onCandidate={onCandidate} onOpenDonor={onOpenDonor} onVotes={onVotes} onPick={setPick} />}

      <div className="tx-panel">
        <div style={{ ...row, justifyContent: "space-between" }}>
          <h3 style={{ margin: 0 }}>Bills you follow <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {fmtNum(mine.d?.rows.length || 0)}{moved ? `, ${moved} with new steps` : ""}</span></h3>
          {moved > 0 && <button className="fec-btn ghost sm" onClick={seen}>Mark the new steps as seen</button>}
        </div>
        {mine.err && <div className="fec-error">{mine.err}</div>}
        {mine.d && !mine.d.rows.length && <div className="fec-empty">You follow no bill yet. Find one below and press Follow. Each new step then shows here, under the bell and in the weekly brief.</div>}
        {mine.d?.rows.length > 0 && <Rows rows={mine.d.rows} onPick={setPick} onFollow={follow} withSession />}
      </div>

      <div className="tx-panel">
        <h3 style={{ margin: 0 }}>Find a bill</h3>
        <div style={{ ...row, marginTop: 8 }}>
          <input style={{ ...inputStyle, width: 260 }} placeholder="Number (HB 12) or words" value={f.q} onChange={(e) => set("q")(e.target.value)} aria-label="Bill number or words" />
          <select style={inputStyle} value={f.session || list.d?.session || ""} onChange={(e) => set("session")(e.target.value)} aria-label="Session">{(list.d?.sessions || []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.special ? " (special)" : ""} · {s.year_start}–{s.year_end}</option>)}</select>
          <select style={{ ...inputStyle, maxWidth: 280 }} value={f.committee} onChange={(e) => set("committee")(e.target.value)} aria-label="Committee"><option value="">Any committee</option>{(list.d?.committees || []).map((c) => <option key={c.name} value={c.name}>{c.name} ({fmtNum(c.n)})</option>)}</select>
          <Seg label="Order" value={f.sort} onChange={set("sort")} options={[["", "Latest step first"], ["number", "By number"]]} />
          {list.d?.sponsor && <span className="tx-pill">sponsored by {list.d.sponsor.name} <button className="tx-linkbtn" aria-label="Show every sponsor" onClick={() => set("sponsor")("")}>✕</button></span>}
        </div>
        {list.err && <div className="fec-error">{list.err}</div>}
        {!list.d && !list.err && <span className="fec-spin">Reading the bills</span>}
        {list.d && <div className="sub" style={{ margin: "8px 0" }}>{fmtNum(list.d.total)} bills</div>}
        {list.d?.rows.length > 0 && <Rows rows={list.d.rows} onPick={setPick} onFollow={follow} />}
        {list.d && !list.d.rows.length && <div className="fec-empty">{list.d.sessions.length ? "No bill fits." : "No bills are loaded yet. They come from LegiScan once a key is set."}</div>}
        {list.d && <Pager offset={off} size={50} total={list.d.total} onGo={setOff} />}
      </div>
    </>
  );
}
