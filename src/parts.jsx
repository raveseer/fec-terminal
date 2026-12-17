// Small pieces shared by the money pages.
import { useCallback, useEffect, useState } from "react";
import { fmtNum, getJSON } from "./lib.js";

export const post = (url, body) => getJSON(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
export const qs = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v != null && v !== false))).toString();
export const inputStyle = { background: "var(--ink)", color: "var(--bone)", border: "1px solid var(--line)", padding: "7px 10px", fontSize: 13, borderRadius: "var(--radius-sm)", minWidth: 0 };
export const num = { textAlign: "right", fontFamily: "var(--font-num)", whiteSpace: "nowrap" };
export const row = { display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" };
export const plural = (n, w, many = `${w}s`) => `${fmtNum(n)} ${n === 1 ? w : many}`;
export const partyPill = (p) => (p ? <span className={`tx-pill ${/^D/i.test(p) ? "dem" : /^R/i.test(p) ? "rep" : ""}`}>{String(p)[0]}</span> : null);
export const Seg = ({ value, onChange, options, label }) => <div className="tx-seg" role="group" aria-label={label}>{options.map(([v, l]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>)}</div>;
export function useGet(url) {
  const [s, setS] = useState({ d: null, err: null, busy: false }), [n, setN] = useState(0);
  useEffect(() => {
    if (!url) { setS({ d: null, err: null, busy: false }); return undefined; }
    let live = true; setS((x) => ({ ...x, err: null, busy: true }));
    const t = setTimeout(() => getJSON(url).then((d) => live && setS({ d, err: null, busy: false })).catch((e) => live && setS({ d: null, err: e.message, busy: false })), 200);
    return () => { live = false; clearTimeout(t); };
  }, [url, n]);
  return { ...s, reload: useCallback(() => setN((x) => x + 1), []) };
}
export const Pager = ({ offset, size, total, onGo }) => total > size && <div className="fec-pager"><button disabled={!offset} onClick={() => onGo(Math.max(0, offset - size))}>◂ Prev</button><span className="fec-tag">{fmtNum(offset + 1)}–{fmtNum(Math.min(offset + size, total))} of {fmtNum(total)}</span><button disabled={offset + size >= total} onClick={() => onGo(offset + size)}>Next ▸</button></div>;
// follow one or more accounts: news of each filing then comes under the bell
export function Follow({ accounts }) { // [{ tnId | candId, name, ... }]
  const [on, setOn] = useState(null), [busy, setBusy] = useState(false), key = accounts.map((a) => a.tnId || a.candId).join();
  useEffect(() => { let live = true; getJSON("/api/alerts").then((d) => { if (!live) return; const have = new Set([...d.following.state.map((w) => `s${w.tnId}`), ...d.following.federal.map((w) => `f${w.candId}`)]); setOn(accounts.length > 0 && accounts.every((a) => have.has(a.tnId ? `s${a.tnId}` : `f${a.candId}`))); }).catch(() => {}); return () => { live = false; }; }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (on == null || !accounts.length) return null;
  const flip = async () => { setBusy(true); try { for (const a of accounts) { const url = a.tnId ? "/api/tn/watch" : "/api/candidates/watch"; if (on) await fetch(`${url}?id=${encodeURIComponent(a.tnId || a.candId)}`, { method: "DELETE" }); else await post(url, a); } setOn(!on); } finally { setBusy(false); } };
  return <button className="fec-btn ghost sm" disabled={busy} aria-pressed={on} onClick={flip} title={on ? "Stop hearing about new filings" : "Hear about each new filing under the bell"}>{on ? "★ Following" : "☆ Follow"}</button>;
}
export const years = (c) => `${Number(c) - 1}–${c}`;
export const Cycle = ({ value, onChange, list, all = "Every year on file" }) => <select style={inputStyle} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Election cycle">{all && <option value="">{all}</option>}{(list || []).map((c) => <option key={c} value={c}>{years(c)}</option>)}</select>;
export const Panel = ({ title, sub, onClose, children, refTo }) => (
  <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)", scrollMarginTop: 80 }} ref={refTo}>
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}><h3 style={{ margin: 0 }}>{title} {sub && <span className="sub" style={{ fontFamily: "var(--font-ui)", fontWeight: 400 }}>· {sub}</span>}</h3><button className="fec-btn ghost sm" onClick={onClose}>Close</button></div>
    {children}
  </div>
);
