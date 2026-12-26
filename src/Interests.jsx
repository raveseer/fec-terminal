// Tennessee → Local → Officials' interests: the Statements of Disclosure of Interests that mayors, commissioners,
// judges, clerks and candidates for local office file with the Tennessee Ethics Commission, for all 95 counties.
// A statement names where income comes from, what is owned and who is owed; it never gives amounts.
// server/interests.js gathers them slowly and keeps them.
import { useEffect, useState } from "react";
import { go } from "./route.js";
import { fmtNum, timeAgo, downloadCSV, getJSON } from "./lib.js";
import { post, qs, inputStyle, row, useGet, Pager, Period, useCycle } from "./parts.jsx";
import { usePlace } from "./PlaceBar.jsx";
import { placeText, placeParam } from "./place.js";

function Statement({ fid, onClose, onOpen }) {
  const { d, err } = useGet(fid ? `/api/tn/interests/local/statement?fid=${fid}` : null);
  if (!fid) return null;
  return (
    <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>{d ? d.name : "Statement of interests"} {d && <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {[d.status, d.office || d.position, d.county && `${d.county} County`].filter(Boolean).join(" · ")} · report year {d.year}{d.filed ? ` · filed ${d.filed}` : ""}</span>}</h3>
        <span style={{ display: "flex", gap: 8, alignItems: "center" }}>{d && <a className="fec-extlink" href={d.url} target="_blank" rel="noopener noreferrer">The statement at the Ethics Commission ↗</a>}<button className="fec-btn ghost sm" onClick={onClose}>Close</button></span>
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {!d && !err && <span className="fec-spin">Reading the statement</span>}
      {d && (
        <>
          <div className="tx-cols">
            {d.sections.filter((s) => s.items.length).map((s) => <div key={s.title} style={{ minWidth: 0 }}><div style={{ fontWeight: 600, fontSize: 13 }}>{s.title}</div>{s.items.map((i, n) => <div key={n} style={{ fontSize: 13, marginTop: 2 }}>{i.name}{i.detail && <span className="sub"> · {i.detail}</span>}</div>)}</div>)}
          </div>
          {!d.sections.some((s) => s.items.length) && <div className="tx-note">This statement names nothing in any part.</div>}
          <div className="sub" style={{ marginTop: 8 }}>Nothing reported under: {d.sections.filter((s) => !s.items.length).map((s) => s.title).join(", ") || "—"}.</div>
          {d.others.length > 0 && <div style={{ ...row, marginTop: 8 }}><span className="sub">Other years by the same filer:</span>{d.others.map((o) => <button key={o.fid} className="fec-chip" onClick={() => onOpen(o.fid)}>{o.year} · {o.position}</button>)}</div>}
          <div className="tx-note">A statement names sources and holdings, not amounts. The filer’s home address is on the Commission’s copy and is not kept here.</div>
        </>
      )}
    </div>
  );
}

export default function LocalInterests({ seed }) {
  const [cycle] = useCycle();
  const [f, setF] = useState({ county: "", year: "", position: "", q: "", names: "", has: false }), [off, setOff] = useState(0), [open, setOpen] = useState(seed?.fid || ""), [tick, setTick] = useState(0), [said, setSaid] = useState(null);
  useEffect(() => { if (seed?.t) setOpen(seed.fid || ""); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  // the counties picked on the Tennessee map: one is this page's county, several are asked for together
  const [place, setPlace] = usePlace(), placeKey = place.join("|");
  useEffect(() => { setF((x) => ({ ...x, county: place.length === 1 ? place[0] : "", position: "" })); setOff(0); }, [placeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setOff(0); }, [cycle]);
  const set = (k) => (v) => { setF((x) => ({ ...x, [k]: v, ...(k === "county" ? { position: "" } : {}) })); setOff(0); };
  const { d, err } = useGet(`/api/tn/interests/local?${qs({ county: f.county, counties: place.length > 1 ? placeParam(place) : "", year: f.year, position: f.position, q: f.q.trim(), names: f.names.trim(), has: f.has ? "1" : "", cycle, offset: off || "", t: tick || "" })}`);
  const st = d?.status;
  // while the app is asking the Commission, look again now and then
  useEffect(() => { if (!st?.running) return undefined; const t = setTimeout(() => setTick((n) => n + 1), 8000); return () => clearTimeout(t); }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (fid) => { setOpen(fid); go({ view: "tennessee", sub: "interests", fid }); if (fid) window.scrollTo({ top: 0, behavior: "smooth" }); };
  const check = async (county) => { setSaid(null); try { const r = await post("/api/tn/interests/local/sync", county ? { county } : {}); setSaid(r.running ? "A check is already running." : county ? `Asking the Ethics Commission for ${county} County’s statements. They appear here as they arrive.` : "Asking the Ethics Commission for what is due."); setTick((n) => n + 1); } catch (e) { setSaid(e.message); } };
  const auto = async (on) => { try { await post("/api/tn/interests/local/auto", { on }); setTick((n) => n + 1); } catch (e) { setSaid(e.message); } };
  const have = new Map((d?.counties || []).map((c) => [c.county, c]));
  const csv = () => downloadCSV(`tn-officials-interests${f.county ? `-${f.county}` : ""}.csv`, ["official", "office", "county", "report_year", "filed", "sources_named", "matched", "statement"], (d?.rows || []).map((r) => [r.name, r.position, r.county, r.year, r.filed, r.read ? r.items : "not read yet", r.named || "", r.url]));
  return (
    <>
      <p className="tx-lede">What local officials say about <b>their own money</b>: where their income comes from, what they are invested in and who they owe. Mayors, commissioners, judges, clerks and candidates in all 95 counties file a statement with the Tennessee Ethics Commission each year.</p>
      <Statement fid={open} onClose={() => show("")} onOpen={show} />
      <div className="tx-panel">
        <div style={row}>
          <select style={inputStyle} value={f.county} onChange={(e) => setPlace(e.target.value ? [e.target.value] : [])} aria-label="County"><option value="">{place.length > 1 ? placeText(place) : "All 95 counties"}</option>{(d?.allCounties || []).map((c) => <option key={c} value={c}>{c}{have.get(c) ? ` (${fmtNum(have.get(c).n)})` : " (not asked yet)"}</option>)}</select>
          <select style={inputStyle} value={f.year} onChange={(e) => set("year")(e.target.value)} aria-label="Report year"><option value="">{cycle ? `Report years ${Number(cycle) - 1} and ${cycle}` : "Every report year"}</option>{(d?.years || []).map((y) => <option key={y.year} value={y.year}>Report year {y.year}</option>)}</select>
          <select style={inputStyle} value={f.position} onChange={(e) => set("position")(e.target.value)} aria-label="Office"><option value="">Every office</option>{(d?.positions || []).map((p) => <option key={p.position} value={p.position}>{p.position} ({fmtNum(p.n)})</option>)}</select>
          <input style={{ ...inputStyle, width: 170 }} value={f.q} onChange={(e) => set("q")(e.target.value)} placeholder="Official’s name" aria-label="Official’s name" />
          <input style={{ ...inputStyle, width: 230 }} value={f.names} onChange={(e) => set("names")(e.target.value)} placeholder="Names a bank, company or lender" aria-label="A source the statement names" title="Find statements that name this source of income, holding, client or lender" />
          <label className="fec-check"><input type="checkbox" checked={f.has} onChange={(e) => set("has")(e.target.checked)} /> names something</label>
          <Period cycle={f.year ? undefined : cycle} note={f.year ? `report year ${f.year} shown` : "by report year"} />
        </div>
        {st && (
          <div className="sub" style={{ marginTop: 10 }}>
            {fmtNum(st.statements)} statements on file from {fmtNum(st.countiesWithAny)} of {st.counties} counties · {fmtNum(st.read)} read{st.waiting > 0 ? `, ${fmtNum(st.waiting)} waiting to be read` : ""}{st.failed > 0 ? `, ${fmtNum(st.failed)} could not be read` : ""} · county lists for {st.years.join(", ")}: {fmtNum(st.lists.done)} of {fmtNum(st.lists.wanted)} asked for
            {st.running ? <> · <span className="fec-spin">asking the Ethics Commission{st.what ? `: ${st.what}` : ""}</span></> : st.lastRunAt ? ` · last asked ${timeAgo(st.lastRunAt)}` : ""}
            {" · "}<button className="tx-linkbtn" disabled={st.running} onClick={() => check(f.county)}>{f.county ? `Check ${f.county} County now` : "Check now"}</button>
            {" · "}<button className="tx-linkbtn" onClick={() => auto(!st.on)}>{st.on ? "Pause the automatic checks" : "Turn the automatic checks back on"}</button>
          </div>
        )}
        {said && <div className="tx-note" role="status">{said}</div>}
        <div className="tx-note">The Commission has no file to download, so the app asks its search a county at a time, a few minutes out of every twenty, with a pause between requests. The first pass over all 95 counties takes a day or two; after that each county’s list is checked weekly.</div>
        {st?.errors?.length > 0 && <div className="tx-note warn">The Commission’s site did not answer for: {st.errors.join("; ")}</div>}
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && (
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ ...row, justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
            <span className="sub">{fmtNum(d.total)} statement{d.total === 1 ? "" : "s"}{f.names.trim() ? ` that name “${f.names.trim()}”` : ""}</span>
            {d.rows.length > 0 && <button className="tx-linkbtn" onClick={csv}>Export this page (CSV)</button>}
          </div>
          <div className="fec-table-wrap">
            <table className="fec-table">
              <thead><tr><th>Official</th><th>Office</th><th>County</th><th>Report year</th><th>Filed</th><th>What it names</th></tr></thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.fid}>
                    <td><button className="tx-linkbtn" style={{ color: "var(--bone)", fontWeight: 600 }} onClick={() => show(r.fid)}>{r.name}</button></td>
                    <td>{r.position}{r.status && <span className="sub"> · {r.status}</span>}</td><td>{r.county}</td><td>{r.year}</td><td className="sub">{r.filed}</td>
                    <td>{r.named ? <span title={r.named}>{r.named.length > 110 ? `${r.named.slice(0, 110)}…` : r.named}</span> : r.read ? (r.items ? `${fmtNum(r.items)} source${r.items === 1 ? "" : "s"}` : <span className="sub">nothing</span>) : <span className="sub">{r.error ? "could not be read" : "not read yet"}</span>}</td>
                  </tr>
                ))}
                {!d.rows.length && <tr><td colSpan={6} className="sub" style={{ padding: 16 }}>{st?.statements ? "No statement fits. Loosen the filters, or choose “All years” at the top." : "No statements are on file yet. Press Check now to start asking the Ethics Commission."}</td></tr>}
              </tbody>
            </table>
          </div>
          <div style={{ padding: "0 16px" }}><Pager offset={d.offset} size={200} total={d.total} onGo={setOff} /></div>
        </div>
      )}
    </>
  );
}
