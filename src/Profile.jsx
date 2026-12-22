// Search: one box for a name, a company or a street address, and one list of everything on file under it:
// gifts given, money raised and spent, payments received, contracts and grants, filings, elections, votes
// and lobbying. The list is put together in server/profile.js from the stored records alone.
import { useEffect, useMemo, useState } from "react";
import { go } from "./route.js";
import { fmtUSD, fmtNum, getJSON } from "./lib.js";
import { qs, inputStyle, num, row, Seg, Period, useCycle } from "./parts.jsx";

const SRC = [["", "All sources"], ["federal", "Federal"], ["state", "State"], ["local", "County and city"], ["public", "Public money"]];
const SRC_NAME = { federal: "Federal", state: "State", local: "County or city", public: "Public money" };
const dateOf = (d) => (/^\d{4}-\d\d-\d\d$/.test(d || "") ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : d || "");
// where a row leads: a page of this app, by its address
const routeOf = (o, r) => {
  if (!o) return null;
  if (o.kind === "state") return { view: "tennessee", sub: "registry", name: r.s === "gave" || r.s === "paid" ? r.other : r.who };
  if (o.kind === "local") return { view: "tennessee", sub: "local", filer: o.id };
  if (o.kind === "localdoc") return /^SL/.test(o.id) ? { view: "tennessee", sub: "late" } : null;
  if (o.kind === "company") return { view: "tennessee", sub: "paid", company: o.id };
  if (o.kind === "bill") return { view: "tennessee", sub: "paid", tab: "bills", bill: o.id };
  if (o.kind === "lobbyist" || o.kind === "employer") return { view: "tennessee", sub: "lobby" };
  if (o.kind === "result") return { view: "tennessee", sub: "results" };
  if (o.kind === "interest") return { view: "tennessee", sub: "interests", fid: o.id };
  if (o.kind === "penalty") return { view: "tennessee", sub: "penalties", q: o.id };
  if (o.kind === "congress") return { view: "tennessee", sub: "congress", tab: o.id };
  return null;
};
const fecLink = (o) => (o?.kind === "link" ? o.id : o?.kind === "cmte" ? `https://www.fec.gov/data/committee/${o.id}/` : o?.kind === "cand" ? `https://www.fec.gov/data/candidate/${o.id}/` : null);
const openRoute = (r) => { go(r); window.dispatchEvent(new PopStateEvent("popstate")); window.scrollTo({ top: 0 }); };

export default function Profile({ seed, onOpenDonor }) {
  const [cycle] = useCycle();
  const [typed, setTyped] = useState(seed?.q || ""), [q, setQ] = useState(seed?.q || ""), [only, setOnly] = useState(seed?.only ? [seed.only] : []);
  const [sec, setSec] = useState(""), [src, setSrc] = useState(""), [min, setMin] = useState(""), [text, setText] = useState("");
  const [d, setD] = useState(null), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (!seed?.t) return; setTyped(seed.q || ""); setQ(seed.q || ""); setOnly(seed.only ? [seed.only] : []); setSec(""); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = qs({ q, cycle, only: only.join("|") });
  useEffect(() => {
    if (q.trim().length < 2) { setD(null); setErr(null); return undefined; }
    let live = true, timer = null;
    const load = () => { setBusy(true); getJSON(`/api/profile?${ask}`).then((x) => { if (live) { setD(x); setErr(null); setBusy(false); } }).catch((e) => { if (!live) return; setErr(e.message); setBusy(false); if (/being built/.test(e.message)) timer = setTimeout(load, 15_000); }); };
    load();
    return () => { live = false; clearTimeout(timer); };
  }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
  const search = (v = typed) => { const t = v.trim(); if (t.length < 2) return; setOnly([]); setSec(""); setQ(t); go({ view: "search", q: t }); };
  const toggle = (id) => setOnly((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  const label = useMemo(() => new Map((d?.matched || []).flatMap((g) => g.items.map((e) => [e.id, `${g.title}: ${e.name}`]))), [d]);
  const rows = useMemo(() => {
    const m = Number(min) || 0, t = text.trim().toUpperCase();
    return (d?.sections || []).filter((s) => !sec || s.id === sec).flatMap((s) => s.rows.map((r) => ({ ...r, section: s.title })))
      .filter((r) => (!src || r.src === src) && (!m || Math.abs(r.amount || 0) >= m) && (!t || `${r.who} ${r.other} ${r.what} ${r.place}`.toUpperCase().includes(t)))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  }, [d, sec, src, min, text]);
  const [limit, setLimit] = useState(200);
  useEffect(() => setLimit(200), [d, sec, src, min, text]);
  const capped = (d?.sections || []).filter((s) => (!sec || s.id === sec) && s.count > s.shown);
  const csv = `/api/profile.csv?${qs({ q, cycle, only: only.join("|"), sections: sec, src, min, text: text.trim() })}`;
  const shownTotal = rows.reduce((a, r) => a + (r.amount || 0), 0);

  return (
    <>
      <p className="tx-lede">Type <b>a name, a company or a street address</b> to see everything on file under it in one list: gifts, payments, filings, elections, contracts, votes and lobbying.</p>
      <div className="tx-panel">
        <div style={row}>
          <input style={{ ...inputStyle, flex: "1 1 300px", maxWidth: 520, fontSize: 14, padding: "9px 12px" }} value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} placeholder="A name, a company, or an address like 500 Church St" aria-label="A name, a company or a street address" />
          <button className="fec-btn" onClick={() => search()} disabled={typed.trim().length < 2}>{busy ? "Searching…" : "Search"}</button>
          <Period cycle={d?.period?.cycle ?? cycle} note="every row and total below" />
        </div>
        {!q && <div className="sub" style={{ marginTop: 8 }}>Nothing is asked of any outside site: the search reads what the app has stored. An address finds state, county and city gifts, since federal reports carry no street.</div>}
      </div>
      {err && <div className="fec-error" role="alert">{err}</div>}
      {d && !d.matched.length && <div className="tx-panel"><div className="tx-note warn" style={{ margin: 0 }}>Nothing on file matches “{d.q}”. Try fewer words, the last name alone, or the company’s short name.</div></div>}

      {d && d.matched.length > 0 && (
        <>
          <div className="tx-panel">
            <h3 style={{ marginTop: 0 }}>On file under “{d.q}” <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· tick the ones you mean to leave the others out{only.length ? <> · <button className="tx-linkbtn" onClick={() => setOnly([])}>show all again</button></> : null}</span></h3>
            {d.matched.map((g) => (
              <div key={g.kind} style={{ marginTop: 8 }}>
                <div className="sub" style={{ marginBottom: 4 }}>{g.title}{g.items.length > 1 ? ` · ${fmtNum(g.items.length)}` : ""}</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {g.items.slice(0, 24).map((e) => (
                    <button key={e.id} className="fec-chip" aria-pressed={only.includes(e.id)} onClick={() => toggle(e.id)} title={e.sub || undefined}
                      style={only.includes(e.id) ? { borderColor: "var(--brass)", color: "var(--brass)" } : only.length ? { opacity: 0.55 } : undefined}>
                      {e.name}{e.sub ? <span className="sub"> · {e.sub}</span> : null}{e.total > 0 ? <span className="sub"> · {fmtUSD(e.total)}</span> : null}
                    </button>
                  ))}
                  {g.items.length > 24 && <span className="sub" style={{ alignSelf: "center" }}>and {fmtNum(g.items.length - 24)} more: add a word to narrow the search</span>}
                </div>
              </div>
            ))}
            {g1(d)}
          </div>

          <div className="tx-kpis">
            {d.sections.filter((s) => s.count > 0).map((s) => (
              <button key={s.id} className="tx-kpi" onClick={() => setSec(sec === s.id ? "" : s.id)} aria-pressed={sec === s.id} style={{ textAlign: "left", cursor: "pointer", font: "inherit", color: "inherit", borderColor: sec === s.id ? "var(--brass)" : undefined }}>
                <span>{s.title}</span><b>{s.total ? fmtUSD(s.total) : fmtNum(s.count)}</b><small>{s.total ? `${fmtNum(s.count)} rows` : s.count === 1 ? "row" : "rows"}</small>
              </button>
            ))}
            {!d.sections.some((s) => s.count > 0) && <div className="tx-kpi"><span>Nothing in this period</span><b>—</b><small>choose “All years” at the top to see every year</small></div>}
          </div>

          <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ ...row, padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
              <Seg label="Section" value={sec} onChange={setSec} options={[["", "Everything"], ...d.sections.filter((s) => s.count > 0).map((s) => [s.id, s.title])]} />
              <select style={inputStyle} value={src} onChange={(e) => setSrc(e.target.value)} aria-label="Source">{SRC.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              <label className="sub">at least $<input style={{ ...inputStyle, width: 90, marginLeft: 4 }} inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/\D/g, ""))} aria-label="Smallest amount" /></label>
              <input style={{ ...inputStyle, width: 190 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Words in the row" aria-label="Words in the row" />
              <span className="sub">{fmtNum(rows.length)} rows{shownTotal ? ` · ${fmtUSD(shownTotal)}` : ""}</span>
              <a className="fec-btn ghost sm" href={csv} download title="Every row that fits, not only the ones listed here">Export CSV</a>
            </div>
            {capped.length > 0 && <div className="tx-note" style={{ margin: "10px 16px" }}>{capped.map((s) => `${s.title}: the newest ${fmtNum(s.shown)} of ${fmtNum(s.count)} rows are listed`).join("; ")}. The totals above and the export cover them all.</div>}
            <div className="fec-table-wrap" style={{ maxHeight: 720, overflowY: "auto" }}>
              <table className="fec-table">
                <thead><tr><th>Date</th><th style={{ minWidth: 200 }}>What</th><th style={{ minWidth: 210 }}>Name</th><th style={{ minWidth: 200 }}>With</th><th style={num}>Amount</th><th>Source</th></tr></thead>
                <tbody>
                  {rows.slice(0, limit).map((r, i) => {
                    const to = routeOf(r.open, r), fec = fecLink(r.open);
                    return (
                      <tr key={`${r.s}-${i}`}>
                        <td style={{ whiteSpace: "nowrap" }}>{dateOf(r.date)}</td>
                        <td><b style={{ fontWeight: 600 }}>{r.section}</b><div className="sub">{r.what}</div></td>
                        <td>{r.s === "gave" && /^donor:/.test(r.ent || "") ? <button className="tx-linkbtn" style={{ color: "var(--bone)" }} onClick={() => onOpenDonor?.(r.who)} title="Open this donor">{r.who}</button> : r.who}{r.place && <div className="sub">{r.place}</div>}{only.length !== 1 && label.get(r.ent) && <div className="sub">{label.get(r.ent)}</div>}</td>
                        <td>{to ? <button className="tx-linkbtn" style={{ color: "var(--bone)", textAlign: "left" }} onClick={() => openRoute(to)}>{r.other}</button> : fec ? <a className="fec-extlink" href={fec} target="_blank" rel="noopener noreferrer">{r.other} ↗</a> : r.other}</td>
                        <td style={num}>{r.amount == null ? "" : fmtUSD(r.amount)}</td>
                        <td className="sub">{SRC_NAME[r.src] || r.src}</td>
                      </tr>
                    );
                  })}
                  {!rows.length && <tr><td colSpan={6} className="sub" style={{ padding: 16 }}>No rows fit. Loosen the filters, or choose “All years” at the top.</td></tr>}
                </tbody>
              </table>
            </div>
            {rows.length > limit && <div style={{ padding: "10px 16px" }}><button className="fec-btn ghost sm" onClick={() => setLimit((n) => n + 400)}>Show {fmtNum(Math.min(400, rows.length - limit))} more</button></div>}
          </div>
          <div className="sub" style={{ margin: "8px 2px" }}>{d.note}</div>
        </>
      )}
    </>
  );
}
// a line under the matched names when more than one person may share the name
function g1(d) {
  const people = (d.matched.find((g) => g.kind === "donor")?.items || []).length;
  return people > 1 ? <div className="tx-note" style={{ marginBottom: 0 }}>{fmtNum(people)} donors on file fit these words. They may be one person written several ways or several people: the employer and state on each help tell them apart.</div> : null;
}
