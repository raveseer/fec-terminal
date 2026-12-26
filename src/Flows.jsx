// Tennessee → Follow the money: totals by industry, PAC and caucus money traced to where it came from,
// what campaigns paid for, outside spending in federal races, gifts through ActBlue and WinRed, and
// lobbyists who gave. The numbers are worked out in server/flows.js.
import { go } from "./route.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { fmtUSD, fmtUSDshort, fmtNum, timeAgo, downloadCSV } from "./lib.js";
import { post, qs, inputStyle, num, row, plural, partyPill, Seg, useGet, Cycle, Period, useCycle, Panel, Follow, years, Pager } from "./parts.jsx";
import { usePlace, PlaceNote } from "./PlaceBar.jsx";
import { placeParam } from "./place.js";

const pct = (x) => (x >= 0.0995 ? `${Math.round(x * 100)}%` : `${(x * 100).toFixed(1)}%`);
const seat = (w) => [w.office && (/^(Senate|House)/.test(w.office) ? `State ${w.office}` : w.office), w.district && Number(w.district) ? `district ${Number(w.district)}` : ""].filter(Boolean).join(", ");
const Busy = ({ children }) => <div className="fec-empty"><span className="fec-spin">{children}</span></div>;
const Err = ({ e }) => (e ? <div className="fec-error" role="alert">{e}</div> : null);
const link = { color: "var(--bone)", fontWeight: 600 };
// a list with a bar behind each amount
function Bars({ title, items, onPick, color, note, right, empty = "Nothing on file." }) {
  const max = Math.max(...items.map((i) => Math.abs(i.total)), 1);
  return (
    <div className="tx-panel"><h3>{title}</h3>{note && <div className="sub" style={{ margin: "-6px 0 8px" }}>{note}</div>}
      {!items.length && <div className="sub">{empty}</div>}
      <ol className="tx-rank">{items.map((it, i) => <li key={`${it.key || it.name}-${i}`} style={color ? { "--bar": color } : undefined}>
        <span className="nm" title={it.name} style={{ whiteSpace: "normal" }}>{onPick && it.pick !== false ? <button style={{ whiteSpace: "normal" }} onClick={() => onPick(it)}>{it.name}</button> : it.name}{it.sub && <span className="sub"> · {it.sub}</span>}</span>
        <span className="amt">{right ? right(it) : fmtUSDshort(it.total)}</span><span className="meter"><i style={{ width: `${Math.max(1, (Math.abs(it.total) / max) * 100)}%` }} /></span></li>)}</ol></div>
  );
}
// scrolls an opened detail into view, but not on first load
function useReveal(key) { const ref = useRef(null); useEffect(() => { if (key) ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [key]); return ref; }
// the item a page has open, kept in step with the address
function useOpen(sub, name, seed) {
  const [id, set] = useState(seed?.[name] || "");
  useEffect(() => { if (seed?.t) set(seed[name] || ""); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  return [id, (v) => { set(v || ""); go({ view: "tennessee", sub, [name]: v || "" }); }];
}

// =============================================================================================
//  Industries
// =============================================================================================
const SRC = [["tn", "State campaigns"], ["fec", "U.S. House and Senate"]];
export function Industries({ seed, onCandidate, onOpenDonor }) {
  const [src, setSrc] = useState("tn"), [cycle] = useCycle(), [pick, setPick] = useOpen("industries", "industry", seed);
  const [place] = usePlace(), counties = placeParam(place); // the counties picked on the Tennessee map: the givers there only
  const { d, err, reload } = useGet(`/api/tn/flow/industries?${qs({ src, cycle, counties })}`);
  const real = (d?.industries || []).filter((i) => !i.plain), rest = (d?.industries || []).filter((i) => i.plain), max = Math.max(...(d?.industries || []).map((i) => i.total), 1);
  const line = (i) => (
    <tr key={i.industry}>
      <td style={{ width: "30%" }}><button className="tx-linkbtn" style={link} onClick={() => setPick(i.industry)}>{i.industry}</button><div style={{ height: 4, marginTop: 5, background: "var(--ink)", borderRadius: 2 }}><i style={{ display: "block", height: "100%", borderRadius: 2, width: `${Math.max(1, (i.total / max) * 100)}%`, background: i.plain ? "var(--muted)" : "var(--brass)" }} /></div></td>
      <td style={num}>{fmtUSD(i.total)}<div className="sub">{pct(i.total / d.total)}</div></td>
      <td style={num}>{fmtUSDshort(i.fromOrgs)}</td><td style={num}>{fmtUSDshort(i.total - i.fromOrgs)}</td><td className="sub">{i.top.join(", ")}</td></tr>);
  return (
    <>
      <p className="tx-lede">Who pays for campaigns, by <b>line of work</b>. A company or PAC is sorted by its name; a person by the employer and job on the report. Open an industry to see the names, and move any that are in the wrong place.</p>
      <PlaceNote info={d?.place} cycle={cycle} />
      <div className="tx-panel"><div style={row}><Seg label="Campaigns" value={src} onChange={setSrc} options={SRC} /><Cycle value={cycle} list={d?.cycles} />{d && <span className="sub">{fmtUSD(d.total)} in itemized gifts{d.choices > 0 ? ` · ${plural(d.choices, "name")} moved by you` : ""}</span>}</div></div>
      <Err e={err} />
      {!d && !err && <Busy>Adding up the gifts</Busy>}
      {pick && d && <Industry key={`${pick}|${counties}`} name={pick} src={src} cycle={cycle} counties={counties} all={d.all} onClose={() => setPick("")} onMoved={reload} onCandidate={onCandidate} onOpenDonor={onOpenDonor} />}
      {d && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table">
        <thead><tr><th>Industry</th><th style={{ textAlign: "right" }}>Gave</th><th style={{ textAlign: "right" }}>Companies and PACs</th><th style={{ textAlign: "right" }}>People who work there</th><th>Largest names</th></tr></thead>
        <tbody>{real.map(line)}<tr><td colSpan={5} className="sub" style={{ paddingTop: 16 }}>Gifts with no industry to name</td></tr>{rest.map(line)}</tbody></table></div></div>}
      <div className="tx-note">“Politicians, parties and caucuses” is money passed on from others; PACs and caucuses shows where it started. “Not sorted” names give no clue to what they do. Small gifts that campaigns did not itemize are not included.</div>
    </>
  );
}
function Industry({ name, src, cycle, counties = "", all, onClose, onMoved, onCandidate, onOpenDonor }) {
  const [q, setQ] = useState(""), [err2, setErr] = useState(null), [said, setSaid] = useState(null);
  const { d, err, reload } = useGet(`/api/tn/flow/industry?${qs({ name, src, cycle, q, counties })}`), ref = useReveal(name);
  const move = async (o, industry) => { setErr(null); try { await post("/api/tn/flow/industry", { key: o.key, name: o.name, industry }); setSaid(industry ? `${o.name} now counts under ${industry}.` : `${o.name} is sorted by its name again.`); reload(); onMoved(); } catch (e) { setErr(e.message); } };
  return (
    <Panel title={name} sub={d ? fmtUSD(d.total) : ""} onClose={onClose} refTo={ref}>
      <Err e={err || err2} />{said && <div className="tx-note" role="status">{said}</div>}
      {!d && !err && <span className="fec-spin">Reading the gifts</span>}
      {d && <div className="tx-cols" style={{ gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)" }}>
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ ...row, padding: "12px 14px" }}><b style={{ fontWeight: 600 }}>{d.orgCount ? plural(d.orgCount, "name") : "No employer or company to list"}</b>{(d.orgCount > 12 || q) && <input style={{ ...inputStyle, width: 180 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a name" aria-label="Find a name" />}</div>
          <div className="fec-table-wrap" style={{ maxHeight: 560, overflowY: "auto" }}><table className="fec-table"><thead><tr><th>Company, PAC or employer</th><th style={{ textAlign: "right" }}>Gave</th><th>Sorted under</th></tr></thead>
            <tbody>{d.orgs.map((o) => <tr key={o.key}><td>{o.own > 0 ? <button className="tx-linkbtn" style={{ color: "var(--bone)" }} onClick={() => onOpenDonor?.(o.name)}>{o.name}</button> : o.name}<div className="sub">{[o.own > 0 && `${fmtUSD(o.own)} itself`, o.staff > 0 && `${fmtUSD(o.staff)} from people`].filter(Boolean).join(", ")}</div></td><td style={num}>{fmtUSD(o.total)}</td>
              <td><select style={{ ...inputStyle, padding: "4px 6px", fontSize: 12, maxWidth: 190 }} value={all.includes(name) ? name : ""} onChange={(e) => move(o, e.target.value)} aria-label={`Industry for ${o.name}`}>{!all.includes(name) && <option value="">{name}</option>}{all.map((i) => <option key={i} value={i}>{i}</option>)}</select>{o.chosen && <button className="tx-linkbtn" style={{ fontSize: 12, marginLeft: 6 }} onClick={() => move(o, "")}>undo</button>}</td></tr>)}</tbody></table></div>
        </div>
        <Bars title="Given to" items={d.to.map((t) => ({ ...t, sub: seat(t) }))} onPick={(t) => onCandidate(t.name)} />
      </div>}
    </Panel>
  );
}

// =============================================================================================
//  PAC and caucus money
// =============================================================================================
const KIND = { politician: "a politician’s PAC", party: "party or caucus", interest: "company or trade group", unsorted: "purpose not clear from its name" };
export function PacMoney({ seed, onCandidate, onOpenDonor, onOpenEntity }) {
  const [kind, setKind] = useState("politician"), [cycle] = useCycle(), [q, setQ] = useState(""), [pick, setPick] = useOpen("pacs", "pac", seed);
  const [place] = usePlace(), counties = placeParam(place); // the counties picked on the Tennessee map: money in from givers there
  const { d, err } = useGet(`/api/tn/flow/pacs?${qs({ kind, cycle, q, counties })}`);
  return (
    <>
      <p className="tx-lede">Politicians’ own PACs, caucuses and parties collect money and <b>pass it on</b> to candidates. Open one to see who filled it and whom it paid.</p>
      <PlaceNote info={d?.place} cycle={cycle} />
      {d?.place && <div className="sub" style={{ marginTop: 4 }}>“Took in” below is what each PAC got from givers there; “gave” is all of the PAC’s giving, wherever its money came from.</div>}
      <div className="tx-panel"><div style={row}>
        <Seg label="Kind" value={kind} onChange={setKind} options={[["politician", "Politicians’ PACs"], ["party", "Parties and caucuses"], ["unsorted", "Unclear"], ["interest", "Companies and trade groups"], ["", "All"]].map(([v, l]) => [v, `${l}${d ? ` (${fmtNum(v ? d.counts[v] || 0 : Object.values(d.counts).reduce((a, b) => a + b, 0))})` : ""}`])} />
        <Cycle value={cycle} list={d?.cycles} /><input style={{ ...inputStyle, width: 190 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="PAC or politician" aria-label="PAC or politician" /></div></div>
      <Err e={err} />
      {pick && <Pac key={`${pick}|${counties}`} id={pick} cycle={cycle} counties={counties} onClose={() => setPick("")} onPac={setPick} onCandidate={onCandidate} onOpenDonor={onOpenDonor} onOpenEntity={onOpenEntity} />}
      {!d && !err && <Busy>Reading the PACs</Busy>}
      {d && !d.rows.length && <div className="fec-empty">No PAC matches.</div>}
      {d?.rows.length > 0 && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table">
        <thead><tr><th>PAC</th><th>{kind === "politician" ? "Whose" : "What it is"}</th><th style={{ textAlign: "right" }}>Took in</th><th style={{ textAlign: "right" }}>Gave to campaigns and PACs on file</th></tr></thead>
        <tbody>{d.rows.map((p) => <tr key={p.id}><td><button className="tx-linkbtn" style={link} onClick={() => setPick(p.id)}>{p.name}</button></td><td className="sub">{p.who || p.ind || KIND[p.kind]}</td><td style={num}>{p.got ? fmtUSD(p.got) : p.read ? "—" : <span className="sub">not read yet</span>}</td><td style={num}>{p.gave ? fmtUSD(p.gave) : "—"}</td></tr>)}</tbody></table></div></div>}
      <div className="tx-note">Whose PAC it is comes from the officers on its registration, or its name. “Gave” counts what the candidates and PACs on file reported receiving, so it can be less than the PAC paid out.</div>
    </>
  );
}
function Pac({ id, cycle, counties = "", onClose, onPac, onCandidate, onOpenDonor, onOpenEntity }) {
  const { d, err } = useGet(`/api/tn/flow/pac?${qs({ id, cycle, counties })}`), ref = useReveal(id);
  const p = d?.pac;
  return (
    <Panel title={p?.name || "PAC"} sub={p ? [p.who ? `${p.who}’s` : KIND[p.kind], cycle ? years(cycle) : "every year on file"].join(" · ") : ""} onClose={onClose} refTo={ref}>
      <Err e={err} />{!d && !err && <span className="fec-spin">Reading its reports</span>}
      {d && <>
        <div style={{ marginTop: 6 }}><Follow accounts={[{ tnId: p.id, name: p.name, office: "PAC" }]} /></div>
        {!d.loaded && <div className="tx-note warn">This PAC’s own reports have not been read yet, so who paid into it is not known. <button className="tx-linkbtn" onClick={() => onOpenEntity?.(p.name)}>Read them from the state ▸</button></div>}
        <div className="tx-kpis"><div className="tx-kpi"><span>Took in</span><b>{fmtUSD(p.got)}</b><small>from {plural(d.donorCount, "donor")}</small></div><div className="tx-kpi"><span>Gave to campaigns and PACs on file</span><b>{fmtUSD(p.gave)}</b></div><div className="tx-kpi"><span>All payments it reported</span><b>{fmtUSD(d.spent.reduce((a, x) => a + x.total, 0))}</b></div></div>
        <div className="tx-cols">
          <Bars title="Who paid in" items={d.donors.slice(0, 30).map((x) => ({ ...x, key: x.dk, sub: [x.ind, pct(x.share)].join(" · ") }))} onPick={(x) => (x.via ? onPac(x.via) : onOpenDonor?.(x.name))} />
          <Bars title="Whom it gave to" items={d.to.slice(0, 30).map((x) => ({ ...x, sub: seat(x) }))} onPick={(x) => (x.isPac ? onPac(x.id) : onCandidate(x.name))} color="var(--olive)" />
        </div>
        {d.sources && <Bars title="Where the money started" note={`When another politician’s PAC or a party paid in, its share is followed back to its own donors. These are estimates${d.tracedFor && d.tracedFor !== d.cycle ? `, worked out for ${years(d.tracedFor)} alone: tracing follows one cycle at a time` : ""}.`} items={d.sources.map((s) => ({ name: s.name, total: s.share, sub: [s.ind, s.via.length ? `through ${s.via.join(", then ")}` : ""].filter(Boolean).join(" · ") }))} right={(s) => pct(s.total)} />}
        <div className="tx-cols">
          <Bars title="By industry" items={d.industries.map((x) => ({ name: x.industry, total: x.total }))} color="var(--muted)" />
          <Bars title="What else it paid for" items={d.payees.map((x) => ({ ...x, sub: x.cat }))} color="var(--muted)" />
        </div></>}
    </Panel>
  );
}

// =============================================================================================
//  What campaigns spent
// =============================================================================================
export function Spending({ seed, onCandidate }) {
  const [src, setSrc] = useState(""), [cycle] = useCycle(), [cat, setCat] = useState(""), [q, setQ] = useState(""), [pick, setPick] = useOpen("spent", "payee", seed);
  const { d, err, busy } = useGet(`/api/tn/flow/spending?${qs({ src, cycle, cat, q })}`), total = (d?.cats || []).reduce((a, c) => a + c.total, 0);
  return (
    <>
      <p className="tx-lede">Where campaigns’ money went: the <b>firms and people they paid</b>, what for, and which campaigns share a vendor.</p>
      <div className="tx-panel"><div style={row}><Seg label="Campaigns" value={src} onChange={setSrc} options={[["", "All"], ["tn", "State"], ["fec", "U.S. House and Senate"]]} /><Cycle value={cycle} list={d?.cycles} />
        <select style={inputStyle} value={cat} onChange={(e) => setCat(e.target.value)} aria-label="What for"><option value="">Every purpose</option>{(d?.order || []).map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <input style={{ ...inputStyle, width: 190 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Firm or person paid" aria-label="Firm or person paid" />{busy && <span className="fec-spin" />}</div></div>
      <Err e={err} />{!d && !err && <Busy>Adding up the payments</Busy>}
      {pick && <Payee key={pick} id={pick} src={src} cycle={cycle} onClose={() => setPick("")} onCandidate={onCandidate} />}
      {d && <div className="tx-cols" style={{ gridTemplateColumns: "minmax(260px, 1fr) minmax(0, 2fr)" }}>
        <div><Bars title="What it paid for" items={d.cats.map((c) => ({ name: c.cat, total: c.total, sub: pct(c.total / total) }))} onPick={(c) => setCat(cat === c.name ? "" : c.name)} />
          <div style={{ marginTop: 14 }}><Bars title="Who spent the most" items={d.spenders.slice(0, 15).map((s) => ({ ...s, sub: seat(s) }))} onPick={(s) => onCandidate(s.name)} color="var(--olive)" /></div></div>
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table">
          <thead><tr><th>Paid to</th><th>Mostly for</th><th style={{ textAlign: "right" }}>Campaigns</th><th style={{ textAlign: "right" }}>Received</th></tr></thead>
          <tbody>{d.payees.map((p) => <tr key={p.key}><td><button className="tx-linkbtn" style={link} onClick={() => setPick(p.key)}>{p.name}</button></td><td className="sub">{p.cat}</td><td style={num}>{fmtNum(p.clients)}</td><td style={num}>{fmtUSD(p.total)}</td></tr>)}</tbody></table></div>{!d.payees.length && <div className="fec-empty">No payment matches.</div>}</div>
      </div>}
      <div className="tx-note">The purpose is sorted from the few words a campaign writes on its report. The list of firms leaves out gifts to other campaigns, transfers, refunds and loans unless you pick that purpose. A media firm’s total is mostly the air time it bought for the campaign.{d && !d.federal ? " Federal spending appears after the next FEC bulk load." : ""}</div>
    </>
  );
}
function Payee({ id, src, cycle, onClose, onCandidate }) {
  const { d, err } = useGet(`/api/tn/flow/payee?${qs({ key: id, src, cycle })}`), ref = useReveal(id);
  return (
    <Panel title={d?.name || "Payee"} sub={d ? `${fmtUSD(d.total)} in ${plural(d.n, "payment")}` : ""} onClose={onClose} refTo={ref}>
      <Err e={err} />{!d && !err && <span className="fec-spin">Reading the payments</span>}
      {d?.names.length > 1 && <div className="sub">Also written {d.names.filter((x) => x !== d.name).join("; ")}</div>}
      {d && <div className="tx-cols"><Bars title="Paid by" items={d.clients.map((c) => ({ ...c, sub: seat(c), pick: !!c.camp }))} onPick={(c) => onCandidate(c.name)} color="var(--olive)" />
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><h3 style={{ padding: "14px 16px 0" }}>Payments</h3><div className="fec-table-wrap" style={{ maxHeight: 460, overflowY: "auto" }}><table className="fec-table"><tbody>{d.payments.map((p, i) => <tr key={i}><td style={{ whiteSpace: "nowrap" }} className="sub">{p.date || "no date"}</td><td>{p.who}<div className="sub">{p.purpose || "no purpose given"}</div></td><td style={num}>{fmtUSD(p.amount)}</td></tr>)}</tbody></table></div></div></div>}
    </Panel>
  );
}

// =============================================================================================
//  Outside spending in federal races
// =============================================================================================
const Sides = ({ s, o }) => <span style={{ fontFamily: "var(--font-num)", whiteSpace: "nowrap" }}>{s > 0 && <span style={{ color: "var(--olive)" }}>{fmtUSDshort(s)} for</span>}{s > 0 && o > 0 && " · "}{o > 0 && <span style={{ color: "var(--rose)" }}>{fmtUSDshort(o)} against</span>}</span>;
export function FederalOutside({ onOpenDonor }) {
  const [cycle] = useCycle(), [by, setBy] = useState("race"), [open, setOpen] = useState(""), [who, setWho] = useState(null);
  const { d, err } = useGet(`/api/tn/flow/outside?${qs({ cycle, by })}`), max = Math.max(...(d?.races || []).map((r) => r.support + r.oppose), 1);
  const funders = useGet(who ? `/api/tn/flow/funders?${qs({ id: who.id, cycle: d?.cycle })}` : null);
  return (
    <>
      <div className="tx-panel"><div style={row}><Seg label="Which" value={by} onChange={(v) => { setBy(v); setOpen(""); }} options={[["race", "In Tennessee’s races"], ["group", "By Tennessee groups, anywhere"]]} /><Cycle value={d?.cycle ?? cycle} list={d?.cycles} all="" />{d && <span className="sub">{fmtUSD(d.total)} across {plural(d.count, "expenditure")}{d.at ? ` · loaded ${timeAgo(d.at)}` : ""}</span>}</div></div>
      <Err e={err} />{!d && !err && <Busy>Reading the notices</Busy>}
      {d && <div className="tx-cols" style={{ gridTemplateColumns: "minmax(0, 2fr) minmax(280px, 1fr)" }}>
        <div className="tx-panel"><h3>By candidate</h3>
          <div className="fec-legend" style={{ marginTop: 0, marginBottom: 8 }}><span><span className="fec-sw" style={{ background: "var(--olive)" }} /> supporting</span><span><span className="fec-sw" style={{ background: "var(--rose)" }} /> opposing</span></div>
          {!d.races.length && <div className="sub">None reported.</div>}
          {d.races.map((r) => <div key={r.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--line-soft)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13, flexWrap: "wrap" }}><span><button className="tx-linkbtn" style={link} aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? "" : r.id)}>{r.name} {open === r.id ? "▾" : "▸"}</button> <span className="sub">{r.office === "S" ? `U.S. Senate, ${r.state}` : r.office === "H" ? `${r.state}-${r.district}` : "President"} {partyPill(r.party)}</span></span><Sides s={r.support} o={r.oppose} /></div>
            <div style={{ display: "flex", gap: 2, height: 6, background: "var(--ink)", borderRadius: 3, overflow: "hidden", marginTop: 5 }}><i style={{ width: `${(r.support / max) * 100}%`, background: "var(--olive)" }} /><i style={{ width: `${(r.oppose / max) * 100}%`, background: "var(--rose)" }} /></div>
            {open === r.id && <div style={{ marginTop: 8 }}>{r.spenders.map((s) => <div key={`${s.id}${s.side}`} style={{ fontSize: 13, padding: "2px 0" }}><button className="tx-linkbtn" onClick={() => setWho(s)}>{s.name}</button> <span className="sub">{s.side === "oppose" ? "against" : "for"}, {fmtUSD(s.total)}</span></div>)}
              <div className="fec-table-wrap" style={{ marginTop: 6, maxHeight: 340, overflowY: "auto" }}><table className="fec-table"><tbody>{r.items.map((it, i) => <tr key={i}><td className="sub" style={{ whiteSpace: "nowrap" }}>{it.date}</td><td>{it.by}<div className="sub">{[it.purpose, it.vendor && `paid to ${it.vendor}`].filter(Boolean).join(", ")}</div></td><td style={{ ...num, color: it.side === "oppose" ? "var(--rose)" : "var(--olive)" }}>{fmtUSD(it.amount)}</td></tr>)}</tbody></table></div></div>}
          </div>)}</div>
        <div>
          {who && <div className="tx-panel" style={{ borderTop: "3px solid var(--brass)", marginTop: 0, marginBottom: 14 }}><div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><h3 style={{ margin: 0 }}>Who funds {who.name}</h3><button className="fec-btn ghost sm" onClick={() => setWho(null)}>Close</button></div>
            <Err e={funders.err} />{funders.busy && <span className="fec-spin">Reading its donors</span>}{funders.d && (funders.d.rows.length ? <ol className="tx-rank" style={{ marginTop: 8 }}>{funders.d.rows.map((x) => <li key={x.name}><span className="nm" style={{ whiteSpace: "normal" }}><button style={{ whiteSpace: "normal" }} onClick={() => onOpenDonor?.(x.name)}>{x.name}</button></span><span className="amt">{fmtUSDshort(x.total)}</span></li>)}</ol> : <div className="sub" style={{ marginTop: 8 }}>None of its donors are stored here.</div>)}
            <div className="tx-note">Only the gifts this app has stored: other committees, and donors from Tennessee. {/^C\d{8}$/.test(who.id) && <a className="fec-extlink" href={`https://www.fec.gov/data/committee/${who.id}/?tab=raising`} target="_blank" rel="noopener noreferrer">The full list at the FEC ↗</a>}</div></div>}
          <div className="tx-panel" style={{ marginTop: 0 }}><h3>Biggest spenders</h3><ol className="tx-rank">{d.spenders.slice(0, 25).map((s) => <li key={s.id || s.name}><span className="nm" style={{ whiteSpace: "normal" }}><button style={{ whiteSpace: "normal" }} onClick={() => setWho(s)}>{s.name}</button></span><span style={{ gridColumn: "1 / -1" }}><Sides s={s.support} o={s.oppose} /></span></li>)}</ol></div></div>
      </div>}
      <div className="tx-note">From the notices groups must send the FEC within 24 or 48 hours of spending. Smaller amounts that only appear in their regular reports are not here. Money for and against a candidate is never added together.</div>
    </>
  );
}

// =============================================================================================
//  ActBlue and WinRed
// =============================================================================================
export function Platforms({ seed }) {
  const [cycle] = useCycle(), [platform, setPlatform] = useState(""), [to, setTo] = useState("tn"), [q, setQ] = useState(""), [pick, setPick] = useOpen("platforms", "campaign", seed), [who, setWho] = useState(null);
  const [place] = usePlace(), counties = placeParam(place); // the counties picked on the Tennessee map: the givers there only
  const { d, err, busy } = useGet(`/api/tn/flow/platforms?${qs({ cycle, platform, to, q, counties })}`), c = cycle || d?.cycle || "";
  const one = useGet(pick ? `/api/tn/flow/platform?${qs({ id: pick, cycle: c })}` : null), person = useGet(who ? `/api/tn/flow/platform?${qs({ dk: who.dk })}` : null), ref = useReveal(pick), ref2 = useReveal(who?.dk);
  return (
    <>
      <p className="tx-lede">ActBlue and WinRed collect gifts online and pass them on, so a campaign’s own report can hide who gave. This shows <b>which campaign each gift was for</b>.</p>
      <PlaceNote info={d?.place} cycle={c} />
      <div className="tx-panel"><div style={row}><Seg label="Campaigns" value={to} onChange={setTo} options={[["tn", "Tennessee campaigns"], ["", "Campaigns anywhere"]]} /><Seg label="Platform" value={platform} onChange={setPlatform} options={[["", "Both"], ["ActBlue", "ActBlue"], ["WinRed", "WinRed"]]} /><Cycle value={d?.cycle ?? cycle} list={d?.cycles} all="" /><input style={{ ...inputStyle, width: 200 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Campaign or donor" aria-label="Campaign or donor" />{busy && <span className="fec-spin" />}</div></div>
      <Err e={err} />
      {d && <div className="tx-kpis">{d.sums.map((s) => <div className="tx-kpi" key={s.platform}><span>Tennesseans through {s.platform}</span><b>{fmtUSDshort(s.total)}</b><small>{plural(s.donors, "donor")}, {plural(s.n, "gift")}, {plural(s.campaigns, "campaign")}</small></div>)}</div>}
      {who && <Panel title={who.name} sub={person.d ? `${fmtUSD(person.d.total)} in ${plural(person.d.n, "gift")}` : ""} onClose={() => setWho(null)} refTo={ref2}><Err e={person.err} />{!person.d && !person.err && <span className="fec-spin">Reading the gifts</span>}
        {person.d && <><div className="tx-cols"><Bars title="Went to" items={person.d.to.map((x) => ({ ...x, sub: x.platform }))} onPick={(x) => setPick(x.id)} /><div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}><table className="fec-table"><tbody>{person.d.gifts.map((g, i) => <tr key={i}><td className="sub" style={{ whiteSpace: "nowrap" }}>{g.date}</td><td>{g.name}<div className="sub">{g.platform}{g.also ? ", also in the campaign’s own report" : ""}</div></td><td style={num}>{fmtUSD(g.amount)}</td></tr>)}</tbody></table></div></div></div></>}</Panel>}
      {pick && <Panel title={one.d?.name || "Campaign"} sub={one.d ? `${fmtUSD(one.d.total)} from Tennesseans in ${plural(one.d.n, "gift")}, ${c ? years(c) : ""}` : ""} onClose={() => setPick("")} refTo={ref}><Err e={one.err} />{!one.d && !one.err && <span className="fec-spin">Reading the gifts</span>}
        {one.d && <><div className="sub">{one.d.also ? `${fmtNum(one.d.also)} of these gifts are also itemized in the campaign’s own report, so do not add the two together.` : ""}</div>
          <div className="tx-cols"><Bars title="Tennessee donors" items={one.d.donors.slice(0, 60).map((x) => ({ ...x, key: x.dk, sub: [x.city, x.occupation].filter(Boolean).join(" · ") }))} onPick={(x) => setWho(x)} />{one.d.states.length > 0 && <Bars title="By state" items={one.d.states.slice(0, 20).map((s) => ({ name: s.state, total: s.total, sub: plural(s.donors, "donor") }))} color="var(--olive)" />}</div></>}</Panel>}
      {!d && !err && <Busy>Reading the platforms’ reports</Busy>}
      {d?.people.length > 0 && <Bars title="Donors with that name" items={d.people.map((p) => ({ ...p, key: p.dk, sub: [p.city, plural(p.n, "gift")].filter(Boolean).join(" · ") }))} onPick={setWho} />}
      {d && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table"><thead><tr><th>Campaign or group</th><th>Through</th><th style={{ textAlign: "right" }}>Tennessee donors</th><th style={{ textAlign: "right" }}>Gave</th></tr></thead><tbody>{d.rows.map((r) => <tr key={`${r.id}${r.platform}`}><td><button className="tx-linkbtn" style={link} onClick={() => setPick(r.id)}>{r.name}</button> <span className="sub">{r.state}</span></td><td className="sub">{r.platform}</td><td style={num}>{fmtNum(r.donors)}</td><td style={num}>{fmtUSD(r.total)}</td></tr>)}</tbody></table></div>{!d.rows.length && <div className="fec-empty">No campaign matches.</div>}</div>}
      <div className="tx-note">Gifts by Tennessee residents, from the FEC’s file of itemized gifts{d?.at ? `, loaded ${timeAgo(d.at)}` : ""}. Many small gifts are not in that file. Tips to the platforms themselves are left out, and refunds are taken off. These totals are kept apart from the rest of the app, because campaigns report the larger gifts too.</div>
    </>
  );
}

// =============================================================================================
//  Lobbyists who gave
// =============================================================================================
export function LobbyGifts({ onCandidate, onOpenDonor }) {
  const [view, setView] = useState("counted"), [busy, setBusy] = useState(false), [err2, setErr] = useState(null), [last, setLast] = useState(null);
  const { d, err, reload } = useGet(`/api/tn/flow/lobbyists?view=${view}`);
  const decide = async (r, decision) => { setBusy(true); setErr(null); try { await post("/api/tn/flow/lobbyist", { lid: r.lid, dk: r.dk, decision, lobbyist: r.lname, donor: r.name }); setLast(decision === "undo" ? null : { r, text: decision === "same" ? `${r.name} now counts as lobbyist ${r.lname}.` : `${r.name} ruled out as ${r.lname}.` }); reload(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return (
    <>
      <div className="tx-panel"><div style={row}><Seg label="Which" value={view} onChange={setView} options={[["counted", `Counted${d ? ` (${fmtNum(d.counts.counted)})` : ""}`], ["waiting", `Waiting for you${d ? ` (${fmtNum(d.counts.waiting)})` : ""}`], ["decided", "Decided"]]} />{d && view === "counted" && <span className="sub">{fmtUSD(d.total)} to state campaigns and PACs</span>}<Period cycle="" note="a lobbyist’s gifts are added up over every year" /></div>
        <div className="tx-note">{view === "waiting" ? "These donors share a lobbyist’s name, and nothing else confirms they are the same person. None is counted until you say so." : "Registered lobbyists whose own gifts are on file. A match counts by itself when the donor’s job is lobbying or the ZIP code is the same; a shared name alone waits for you."}</div></div>
      <Err e={err || err2} />{last && <div className="tx-note" role="status">{last.text} <button className="tx-linkbtn" disabled={busy} onClick={() => decide(last.r, "undo")}>Undo</button></div>}
      {!d && !err && <Busy>Comparing the roster with the donors</Busy>}
      {d && view === "counted" && <div className="tx-cols" style={{ gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)" }}>
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table"><thead><tr><th>Lobbyist</th><th>Gave as</th><th style={{ textAlign: "right" }}>Gave</th><th>Last gift</th></tr></thead><tbody>{d.people.map((p) => <tr key={p.lid}><td><b style={{ fontWeight: 600 }}>{p.name}</b><div className="sub">{p.city}</div></td><td>{p.as.map((a) => <div key={a.dk}><button className="tx-linkbtn" onClick={() => onOpenDonor?.(a.name)}>{a.name}</button><span className="sub"> · {[a.occupation || a.employer, a.how].filter(Boolean).join(" · ")}</span></div>)}</td><td style={num}>{fmtUSD(p.total)}<div className="sub">{plural(p.n, "gift")}</div></td><td style={{ whiteSpace: "nowrap" }}>{p.last || "—"}</td></tr>)}</tbody></table></div>{!d.people.length && <div className="fec-empty">None yet.</div>}</div>
        <Bars title="Their gifts went to" items={d.to.map((t) => ({ ...t, sub: seat(t) }))} onPick={(t) => onCandidate(t.name)} /></div>}
      {d && view === "waiting" && <div className="tx-panel" style={{ padding: 0 }}>{!d.waiting.length && <div className="fec-empty">Nothing waiting.</div>}{d.waiting.map((r) => <div key={`${r.lid}${r.dk}`} style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
        <div style={{ minWidth: 0, flex: 1 }}><button className="tx-linkbtn" style={link} onClick={() => onOpenDonor?.(r.name)}>{r.name}</button> <span className="sub">{[r.city, r.zip, r.employer, r.occupation].filter(Boolean).join(" · ")} · {fmtUSD(r.total)} in {plural(r.n, "gift")}</span>
          <div style={{ fontSize: 13 }}>Is this lobbyist <b style={{ fontWeight: 600 }}>{r.lname}</b>{r.lcity ? ` of ${r.lcity}` : ""}? <span className="sub">{[r.same_city ? "Same city." : "Different city.", r.rivals > 1 ? `${r.rivals} donors share this name.` : "The only donor with this name."].join(" ")}</span></div></div>
        <span style={{ display: "flex", gap: 6 }}><button className="fec-btn sm" disabled={busy} onClick={() => decide(r, "same")}>Same person</button><button className="fec-btn ghost sm" disabled={busy} onClick={() => decide(r, "different")}>Not the same</button></span></div>)}</div>}
      {d && view === "decided" && <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}>{!d.decided.length ? <div className="fec-empty">No decisions yet.</div> : <div className="fec-table-wrap"><table className="fec-table"><tbody>{d.decided.map((r) => <tr key={`${r.lid}${r.dk}`}><td>{r.name}</td><td>{r.decision === "same" ? "is" : "is not"} {r.lname}</td><td style={{ textAlign: "right" }}><button className="fec-btn ghost sm" disabled={busy} onClick={() => decide(r, "undo")}>Undo</button></td></tr>)}</tbody></table></div>}</div>}
    </>
  );
}

// =============================================================================================
//  One campaign: money in, money out
// =============================================================================================
// Both sides share one scale. Names sit beside the bars, so color only separates in from out.
function FlowChart({ from, spent, name }) {
  const [hot, setHot] = useState(null), W = 1000, H = 340, top = 26, gap = 5, bx = 310, cx = W / 2 - 9;
  const side = (items, n) => { const l = items.filter((x) => x.total > 0), head = l.slice(0, n), rest = l.slice(n); return rest.length ? [...head, { name: `${rest.length} other purposes`, total: rest.reduce((a, x) => a + x.total, 0) }] : head; };
  const L = side(from, 6), Rr = side(spent, 8), sum = (l) => l.reduce((a, x) => a + x.total, 0), big = Math.max(sum(L), sum(Rr), 1), room = H - top - 10 - gap * (Math.max(L.length, Rr.length) - 1), k = room / big;
  const place = (l) => { const min = 15, hs = l.map((x) => Math.max(2, x.total * k)), pitch = hs.map((h) => Math.max(h, min)), all = pitch.reduce((a, b) => a + b, 0) + gap * (l.length - 1); let y = top + Math.max(0, (H - top - 10 - all) / 2), c = top + (H - top - 10 - sum(l) * k) / 2; return l.map((x, i) => { const o = { ...x, y: y + (pitch[i] - hs[i]) / 2, h: hs[i], c, ch: x.total * k }; y += pitch[i] + gap; c += x.total * k; return o; }); };
  const A = place(L), B = place(Rr), band = (x1, y1, h1, x2, y2, h2) => { const m = (x1 + x2) / 2; return `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2} L${x2},${y2 + h2} C${m},${y2 + h2} ${m},${y1 + h1} ${x1},${y1 + h1} Z`; };
  const part = (o, i, left) => { const key = `${left}${i}`, color = left ? "var(--olive)" : "var(--brass)", total = sum(left ? L : Rr), dim = hot && hot !== key; return (
    <g key={key} onMouseEnter={() => setHot(key)} onMouseLeave={() => setHot(null)} opacity={dim ? 0.35 : 1}><title>{`${o.name}: ${fmtUSD(o.total)}, ${pct(o.total / total)}`}</title>
      <path d={left ? band(bx + 12, o.y, o.h, cx - 2, o.c, o.ch) : band(cx + 20, o.c, o.ch, W - bx - 12, o.y, o.h)} fill={color} opacity={0.22} />
      <rect x={left ? bx : W - bx - 12} y={o.y} width={12} height={o.h} rx={Math.min(3, o.h / 2)} fill={color} />
      <text x={left ? bx - 10 : W - bx + 10} y={o.y + o.h / 2 + 4.5} textAnchor={left ? "end" : "start"} fontSize={13} fill="var(--bone)">{o.name}<tspan fill="var(--muted)" fontSize={12}>{`  ${fmtUSDshort(o.total)}`}</tspan></text></g>); };
  return (
    <svg className="fl-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${name}: ${fmtUSD(sum(L))} in itemized gifts came in and ${fmtUSD(sum(Rr))} in itemized payments went out`}>
      <text x={bx + 12} y={14} textAnchor="end" fontSize={13} fontWeight={600} fill="var(--muted)">Money in, {fmtUSDshort(sum(L))}</text><text x={W - bx - 12} y={14} fontSize={13} fontWeight={600} fill="var(--muted)">Money out, {fmtUSDshort(sum(Rr))}</text>
      {A.map((o, i) => part(o, i, true))}{B.map((o, i) => part(o, i, false))}
      <rect x={cx} y={top + (H - top - 10 - big * k) / 2} width={18} height={big * k} rx={3} fill="var(--bone)" opacity={0.75} />
    </svg>
  );
}
export function CampaignFlow({ state, federal, name, onOpenDonor, onPac, onPayee }) {
  const [cycle] = useCycle(), [d, setD] = useState(null), [b, setB] = useState(null), [err, setErr] = useState(null), key = useMemo(() => JSON.stringify([state, federal]), [state, federal]);
  useEffect(() => { let live = true; setErr(null); post("/api/tn/flow/campaign", { state, federal, cycle }).then((x) => live && setD(x)).catch((e) => live && setErr(e.message)); if (state.length) post("/api/tn/flow/behind", { rids: state, cycle }).then((x) => live && setB(x)).catch(() => live && setB(null)); else setB(null); return () => { live = false; }; }, [key, cycle]); // eslint-disable-line react-hooks/exhaustive-deps
  const through = useGet(state.length ? `/api/tn/flow/through?${qs({ rid: state.join(","), cycle })}` : null).d;
  if (err) return <Err e={err} />;
  if (!d) return <Busy>Following the money</Busy>;
  const none = !d.from.length && !d.spent.length;
  return (
    <>
      <div className="tx-panel"><div style={{ ...row, justifyContent: "space-between" }}><h3 style={{ margin: 0 }}>Money in and money out</h3><Cycle value={cycle} list={d.cycles} /></div>
        {none ? <div className="sub" style={{ marginTop: 10 }}>No itemized gifts or payments on file for these accounts{cycle ? " in that cycle" : ""}.</div> : <FlowChart from={d.from} spent={d.spent.map((s) => ({ name: s.name, total: s.total }))} name={name} />}
        <div className="fl-small"><Bars title="Money in" items={d.from} color="var(--olive)" /><Bars title="Money out" items={d.spent} /></div>
        <div className="tx-note">Itemized gifts and payments only, so the two sides need not match: small gifts, loans and money kept from earlier elections are not shown.{!d.federalSpending ? " Federal spending appears after the next FEC bulk load." : ""}</div></div>
      {b && b.pacs.length > 0 && <div className="tx-panel"><h3>Behind the PACs</h3>
        <div className="sub" style={{ marginBottom: 10 }}>{b.traced > 0 ? <>{fmtUSD(b.traced)} of this came through politicians’ PACs, parties and PACs whose purpose is unclear. Followed back through their own reports, it started with these donors. The amounts are <b>estimates</b>: a PAC’s money is pooled, so each donor is given the share they paid in that election cycle.</> : "Every PAC that gave here belongs to a company or trade group, so there is nothing further to trace."}{b.untraced > 0 ? ` ${fmtUSD(b.untraced)} more came through PACs whose reports have not been read.` : ""}</div>
        {through?.total > 0 && <ThreeFlow d={through} name={name} onPick={(col, o) => (col === 1 ? onPac?.(o.id) : col === 0 && !o.plain ? onOpenDonor?.(o.name) : null)} />}
        <div className="tx-cols">{b.sources.length > 0 && <Bars title="Where it started" items={b.sources.slice(0, 25).map((s) => ({ ...s, key: s.dk, sub: `through ${s.via.join(", ")}` }))} onPick={(s) => onOpenDonor?.(s.name)} right={(s) => `≈ ${fmtUSDshort(s.total)}`} />}
          <Bars title="PACs that gave" items={b.pacs.slice(0, 25).map((p) => ({ ...p, sub: p.who ? `${p.who}’s` : p.ind || KIND[p.kind] }))} onPick={(p) => onPac?.(p.id)} color="var(--olive)" /></div></div>}
      {!none && <div className="tx-cols"><Bars title="By industry" items={d.industries.map((i) => ({ name: i.industry, total: i.total, sub: plural(i.n, "gift") }))} color="var(--olive)" /><Bars title="Paid to" items={d.payees.slice(0, 25).map((p) => ({ ...p, sub: p.cat }))} onPick={(p) => onPayee?.(p.key)} /></div>}
    </>
  );
}

// =============================================================================================
//  Donor → PAC → candidate
// =============================================================================================
// Three columns on one scale: who filled the PACs, the PACs, and whom they paid. Names sit beside the
// bars, so color only tells the columns apart. Pointing at a bar lights what it connects to.
const clip = (s, n) => (String(s || "").length > n ? `${String(s).slice(0, n - 1).trimEnd()}…` : String(s || ""));
function ThreeFlow({ d, onPick, name }) {
  const [over, setHot] = useState(null), W = 1000, top = 30, gap = 6, bw = 12, X = [300, 500, 745], min = 17;
  const cols = [d.sources, d.pacs, d.to], rows = Math.max(...cols.map((c) => c.length), 1), H = Math.max(230, top + 14 + rows * 27), room = H - top - 10;
  // the largest scale at which every column still fits with a line of room for each name
  const fits = (k) => cols.every((c) => c.reduce((a, o) => a + Math.max(o.total * k, min), 0) + gap * (c.length - 1) <= room);
  let lo = 0, hi = room / Math.max(d.total, 1);
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; }
  const place = (l) => { const hs = l.map((o) => Math.max(2, o.total * lo)), pitch = hs.map((h) => Math.max(h, min)), all = pitch.reduce((a, b) => a + b, 0) + gap * (l.length - 1); let y = top + Math.max(0, (room - all) / 2); return new Map(l.map((o, i) => { const p = { ...o, y: y + (pitch[i] - hs[i]) / 2, h: hs[i] }; y += pitch[i] + gap; return [o.id, p]; })); };
  const [A, B, C] = cols.map(place);
  // each band leaves its bar in the order of where it lands, so bands cross as little as they can
  const lay = (links, L, R, fl, fr, x1, x2) => {
    const at = new Map(), ol = new Map(), or = new Map(), ok = links.filter((l) => L.has(l[fl]) && R.has(l[fr]));
    for (const l of [...ok].sort((p, q) => R.get(p[fr]).y - R.get(q[fr]).y)) { const a = L.get(l[fl]), h = a.total ? (l.total / a.total) * a.h : 0, o = ol.get(a.id) || 0; at.set(l, { y1: a.y + o, h1: h }); ol.set(a.id, o + h); }
    for (const l of [...ok].sort((p, q) => L.get(p[fl]).y - L.get(q[fl]).y)) { const b = R.get(l[fr]), h = b.total ? (l.total / b.total) * b.h : 0, o = or.get(b.id) || 0; Object.assign(at.get(l), { y2: b.y + o, h2: h }); or.set(b.id, o + h); }
    return ok.map((l) => ({ ...l, ...at.get(l), a: `${fl}${l[fl]}`, b: `${fr}${l[fr]}`, x1, x2, from: L.get(l[fl]).name, to: R.get(l[fr]).name, left: fl === "s" }));
  };
  const links = [...lay(d.sp, A, B, "s", "p", X[0] + bw, X[1]), ...lay(d.pr, B, C, "p", "r", X[1] + bw, X[2])];
  // the bar under the pointer, unless the picture has changed since and it is no longer there
  const hot = over && (over[0] === "s" ? A : over[0] === "p" ? B : C).has(over.slice(1)) ? over : null;
  const lit = hot ? new Set([hot, ...links.filter((l) => l.a === hot || l.b === hot).flatMap((l) => [l.a, l.b])]) : null;
  const band = (l) => { const m = (l.x1 + l.x2) / 2; return `M${l.x1},${l.y1} C${m},${l.y1} ${m},${l.y2} ${l.x2},${l.y2} L${l.x2},${l.y2 + l.h2} C${m},${l.y2 + l.h2} ${m},${l.y1 + l.h1} ${l.x1},${l.y1 + l.h1} Z`; };
  const node = (o, col) => {
    const key = `${"spr"[col]}${o.id}`, can = onPick && !o.other, color = col === 0 ? "var(--olive)" : col === 1 ? "var(--bone)" : "var(--brass)", tx = col === 0 ? X[0] - 9 : X[col] + bw + (col === 1 ? 7 : 9);
    return (
      <g key={key} opacity={lit && !lit.has(key) ? 0.3 : 1} onMouseEnter={() => setHot(key)} onMouseLeave={() => setHot(null)} onClick={can ? () => onPick(col, o) : undefined} style={can ? { cursor: "pointer" } : undefined}>
        <title>{`${o.name}: ${col === 0 && !o.plain ? "about " : ""}${fmtUSD(o.total)}, ${pct(o.total / (d.total || 1))}`}</title>
        <rect x={X[col]} y={o.y} width={bw} height={o.h} rx={Math.min(3, o.h / 2)} fill={color} opacity={col === 1 ? 0.75 : o.plain ? 0.55 : 1} />
        <text x={tx} y={o.y + o.h / 2 + 4.5} textAnchor={col === 0 ? "end" : "start"} fontSize={13} fill={o.plain ? "var(--muted)" : "var(--bone)"} stroke={col === 1 ? "var(--panel)" : undefined} strokeWidth={col === 1 ? 4 : undefined} strokeLinejoin="round" paintOrder="stroke">{clip(o.name, col === 0 ? 30 : 24)}<tspan fill="var(--muted)" fontSize={12}>{`  ${col === 0 && !o.plain ? "≈ " : ""}${fmtUSDshort(o.total)}`}</tspan></text>
      </g>);
  };
  return (
    <svg className="fl-chart" viewBox={`0 0 ${W} ${H}`} role="img" onMouseLeave={() => setHot(null)} aria-label={`${name ? `${name}: ` : ""}${fmtUSD(d.total)} went from ${plural(d.counts.sources, "donor")} through ${plural(d.counts.pacs, "PAC")} to ${plural(d.counts.to, "candidate")}.`}>
      <text x={X[0] + bw} y={16} textAnchor="end" fontSize={13} fontWeight={600} fill="var(--muted)">Who filled the PACs (estimates)</text><text x={X[1] + bw / 2} y={16} textAnchor="middle" fontSize={13} fontWeight={600} fill="var(--muted)">PACs</text><text x={X[2]} y={16} fontSize={13} fontWeight={600} fill="var(--muted)">Candidates paid</text>
      {links.map((l, i) => <path key={i} d={band(l)} fill={l.left ? "var(--olive)" : "var(--brass)"} opacity={lit ? (lit.has(l.a) && lit.has(l.b) && (l.a === hot || l.b === hot) ? 0.45 : 0.06) : 0.2}><title>{`${l.from} → ${l.to}: ${l.left ? "about " : ""}${fmtUSD(l.total)}`}</title></path>)}
      {[...A.values()].map((o) => node(o, 0))}{[...B.values()].map((o) => node(o, 1))}{[...C.values()].map((o) => node(o, 2))}
    </svg>
  );
}
const PAC_KINDS = [["", "All PACs"], ["politician", "Politicians’ PACs"], ["party", "Parties and caucuses"], ["unsorted", "Unclear"], ["interest", "Companies and trade groups"]];
export function Through({ seed, onCandidate, onOpenDonor, onPac }) {
  const from = (x) => ({ src: x?.src || "", pac: x?.pac || "", rid: x?.rid || "" });
  const [cycle] = useCycle(), [kind, setKind] = useState(""), [q, setQ] = useState(""), [f, setF] = useState(from(seed));
  useEffect(() => { if (seed?.t) setF(from(seed)); }, [seed?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (x) => { const n = { ...f, ...x }; setF(n); go({ view: "tennessee", sub: "through", ...n }); };
  const [place] = usePlace(), counties = placeParam(place); // the counties picked on the Tennessee map: each donor's share given from there
  const { d, err } = useGet(`/api/tn/flow/through?${qs({ cycle, kind, q: f.src ? "" : q.trim().length > 1 ? q.trim() : "", ...f, counties })}`);
  const pick = (col, o) => { if (o.other || (col === 0 && o.plain)) return; set(col === 0 ? { src: o.id } : col === 1 ? { pac: o.id } : { rid: o.id }); };
  const chip = (label, text, clear, open) => <span className="tx-pill" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>{label}: <b style={{ fontWeight: 600 }}>{text}</b>{open && <button className="tx-linkbtn" onClick={open}>open ▸</button>}<button className="tx-linkbtn" onClick={clear} aria-label={`Stop showing only ${text}`}>✕</button></span>;
  const nameOf = (list, id) => list.find((x) => x.id === id)?.name || id;
  const csv = () => downloadCSV(`tn-donor-pac-candidate-${cycle || "all"}.csv`, ["from", "to", "amount", "what"], [...d.sp.map((l) => [nameOf(d.sources, l.s), nameOf(d.pacs, l.p), l.total, "donor to PAC, estimated share of what the PAC gave"]), ...d.pr.map((l) => [nameOf(d.pacs, l.p), nameOf(d.to, l.r), l.total, "PAC to candidate, as reported"])]);
  const narrowed = f.src || f.pac || f.rid || (q.trim().length > 1 && !f.src);
  return (
    <>
      <p className="tx-lede">Money that reached state candidates <b>through a PAC</b>: who filled the PAC, the PAC, and the candidates it paid. Click a donor, a PAC or a candidate to see only the money that ran through it.</p>
      <PlaceNote info={d?.place} cycle={cycle} />
      {d?.place && <div className="sub" style={{ marginTop: 4 }}>A PAC’s money is pooled, so this is each PAC’s giving cut down to the share its donors there put in. A company or trade PAC’s own money has no giver and is left out.</div>}
      <div className="tx-panel"><div style={row}>
        <Cycle value={cycle} list={d?.cycles} /><Seg label="Kind of PAC" value={kind} onChange={setKind} options={PAC_KINDS} />
        <input style={{ ...inputStyle, width: 200 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a donor behind the PACs" aria-label="Find a donor behind the PACs" disabled={!!f.src} /></div>
        {(f.src || f.pac || f.rid) && <div style={{ ...row, marginTop: 10 }}><span className="sub">Showing only</span>
          {f.src && chip("donor", d?.focus?.src || "…", () => set({ src: "" }), d?.focus?.src ? () => onOpenDonor?.(d.focus.src) : null)}
          {f.pac && chip("PAC", d?.focus?.pac || "…", () => set({ pac: "" }), () => onPac?.(f.pac))}
          {f.rid && chip("candidate", d?.focus?.to?.join(", ") || "…", () => set({ rid: "" }), d?.focus?.to?.[0] ? () => onCandidate?.(d.focus.to[0]) : null)}</div>}
      </div>
      <Err e={err} />
      {!d && !err && <Busy>Following the money through the PACs</Busy>}
      {d && !d.total && <div className="fec-empty">No PAC money to candidates matches{cycle ? ` in ${years(cycle)}` : ""}.</div>}
      {d && d.total > 0 && <>
        <div className="tx-kpis">
          <div className="tx-kpi"><span>{narrowed ? "Through these PACs" : "PAC money to candidates"}</span><b>{fmtUSD(d.total)}</b><small>{cycle ? years(cycle) : "every year on file"}{f.src || (q.trim().length > 1 && !f.src) ? " · the chosen donors’ estimated share" : ""}</small></div>
          <div className="tx-kpi"><span>Donors behind it</span><b>{fmtNum(d.counts.sources)}</b><small>named on the PACs’ own reports</small></div>
          <div className="tx-kpi"><span>PACs</span><b>{fmtNum(d.counts.pacs)}</b></div>
          <div className="tx-kpi"><span>Candidates paid</span><b>{fmtNum(d.counts.to)}</b></div>
        </div>
        <div className="tx-panel"><ThreeFlow d={d} onPick={pick} />
          <div className="fl-small"><Bars title="Who filled the PACs (estimates)" items={d.sources} onPick={(o) => pick(0, o)} color="var(--olive)" right={(o) => `${o.plain ? "" : "≈ "}${fmtUSDshort(o.total)}`} /><Bars title="PACs" items={d.pacs} onPick={(o) => pick(1, o)} color="var(--muted)" /><Bars title="Candidates paid" items={d.to} onPick={(o) => pick(2, o)} /></div>
          <div className="tx-note">The right half is what candidates reported receiving from each PAC. The left half is an <b>estimate</b>: a PAC’s money is pooled, so each donor is given the share they paid into it in that election cycle, and money that came through another politician’s PAC or a party is followed back up to three PACs deep. A company’s or trade group’s own PAC is not followed further. Only state PACs and state candidates are here. <button className="tx-linkbtn" onClick={csv}>CSV</button></div></div>
      </>}
    </>
  );
}

// =============================================================================================
//  Shared addresses
// =============================================================================================
export function Addresses({ seed, onCandidate, onOpenDonor, onOpenLocal }) {
  const [cycle] = useCycle(), [pacs, setPacs] = useState(false), [toPacs, setToPacs] = useState(false), [together, setTogether] = useState(false), [q, setQ] = useState(""), [off, setOff] = useState(0), [pick, setPick] = useOpen("addresses", "address", seed);
  const flag = (set) => (e) => { set(e.target.checked); setOff(0); };
  useEffect(() => { setOff(0); }, [cycle]); // the app's period changed: back to the first page
  const [place] = usePlace(), counties = placeParam(place); // the counties picked on the Tennessee map: the addresses there only
  useEffect(() => { setOff(0); }, [counties]);
  const { d, err } = useGet(`/api/tn/flow/addresses?${qs({ cycle, pacs: pacs ? "1" : "", topacs: toPacs ? "1" : "", together: together ? "1" : "", q: q.trim().length > 1 ? q.trim() : "", offset: off || "", counties })}`);
  const csv = () => downloadCSV(`tn-shared-addresses-${cycle || "all"}.csv`, ["address", "city", "state", "zip", "organizations", "names", "gave", "gifts", "recipients", "most_giving_to_one_recipient", "last_gift"], d.rows.map((g) => [g.line, g.city, g.state, g.zip, g.orgs, g.names.join(" | "), g.total, g.gifts, g.recipients, g.together, g.last]));
  return (
    <>
      <p className="tx-lede">Companies that gave to candidates <b>from the same street address</b>. Businesses under one owner often share an address, and each can give up to the limit. A shared address is a lead to check, not proof: office towers, law firms and registered agents house many unrelated companies.</p>
      <PlaceNote info={d?.place} cycle={cycle} what="addresses" />
      <div className="tx-panel"><div style={row}>
        <Cycle value={cycle} list={d?.cycles} />
        <input style={{ ...inputStyle, width: 220 }} value={q} onChange={(e) => { setQ(e.target.value); setOff(0); }} placeholder="Street, city, ZIP or company" aria-label="Street, city, ZIP or company" />
        <label className="sub"><input type="checkbox" checked={together} onChange={flag(setTogether)} /> Only where two or more gave to the same candidate</label>
        <label className="sub"><input type="checkbox" checked={toPacs} onChange={flag(setToPacs)} /> Count gifts to PACs and parties too</label>
        <label className="sub"><input type="checkbox" checked={pacs} onChange={flag(setPacs)} /> Include PACs among the givers</label></div></div>
      <Err e={err} />
      {pick && <Address key={pick} id={pick} cycle={cycle} pacs={pacs} toPacs={toPacs} onClose={() => setPick("")} onCandidate={onCandidate} onOpenDonor={onOpenDonor} onOpenLocal={onOpenLocal} />}
      {!d && !err && <Busy>Grouping the addresses</Busy>}
      {d && !d.rows.length && <div className="fec-empty">No address has two organizations giving{cycle ? ` in ${years(cycle)}` : ""}.</div>}
      {d?.rows.length > 0 && <>
        <div className="tx-kpis"><div className="tx-kpi"><span>Addresses with two or more</span><b>{fmtNum(d.total)}</b><small>{cycle ? years(cycle) : "every year on file"}</small></div><div className="tx-kpi"><span>Given from them</span><b>{fmtUSDshort(d.amount)}</b></div></div>
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap"><table className="fec-table">
          <thead><tr><th>Address</th><th>Organizations there</th><th style={{ textAlign: "right" }}>Gave</th><th style={{ textAlign: "right" }}>To how many</th><th style={{ textAlign: "right" }}>Most giving to one</th><th>Last gift</th></tr></thead>
          <tbody>{d.rows.map((g) => <tr key={g.key}>
            <td><button className="tx-linkbtn" style={link} onClick={() => setPick(g.key)}>{g.line}</button><div className="sub">{[[g.city, g.state].filter(Boolean).join(", "), g.zip].filter(Boolean).join(" ")}</div></td>
            <td>{g.names.join("; ")}{g.orgs > g.names.length && <span className="sub"> and {fmtNum(g.orgs - g.names.length)} more</span>}<div className="sub">{plural(g.orgs, "organization")}</div></td>
            <td style={num}>{fmtUSD(g.total)}<div className="sub">{plural(g.gifts, "gift")}</div></td><td style={num}>{fmtNum(g.recipients)}</td>
            <td style={num}>{g.together > 1 ? `${g.together} of ${g.orgs}` : "—"}</td><td style={{ whiteSpace: "nowrap" }}>{g.last || "—"}</td></tr>)}</tbody></table></div></div>
        <Pager offset={d.offset} size={100} total={d.total} onGo={setOff} />
      </>}
      <div className="tx-note">Addresses come from the line each donor has on the campaign report: state reports that have been read, and county and city reports filed with an address. Suite and floor numbers are set aside, so a group is a building; open one to see each suite. Only names that say they are an organization (LLC, Inc, Company and the like) are grouped, so some businesses are missed and households are left out. “Most giving to one” is how many of the organizations gave to the same candidate or committee. {d?.rows.length > 0 && <button className="tx-linkbtn" onClick={csv}>CSV</button>}</div>
    </>
  );
}
function Address({ id, cycle, pacs, toPacs, onClose, onCandidate, onOpenDonor, onOpenLocal }) {
  const { d, err } = useGet(`/api/tn/flow/address?${qs({ key: id, cycle, pacs: pacs ? "1" : "", topacs: toPacs ? "1" : "" })}`), ref = useReveal(id);
  const open = (r) => (r.src === "local" ? onOpenLocal?.(r.rid) : onCandidate?.(r.name || r.to));
  return (
    <Panel title={d ? d.line : "Address"} sub={d ? [[d.city, d.state].filter(Boolean).join(", "), d.zip, cycle ? years(cycle) : "every year on file"].filter(Boolean).join(" · ") : ""} onClose={onClose} refTo={ref}>
      <Err e={err} />{!d && !err && <span className="fec-spin">Reading the gifts from this address</span>}
      {d && <>
        <div className="tx-kpis"><div className="tx-kpi"><span>Organizations</span><b>{fmtNum(d.members.length)}</b></div><div className="tx-kpi"><span>Gave</span><b>{fmtUSD(d.total)}</b><small>{plural(d.giftCount, "gift")}</small></div><div className="tx-kpi"><span>Candidates and committees paid</span><b>{fmtNum(d.recipients.length)}</b></div></div>
        <div className="tx-cols">
          <Bars title="Who gave from here" items={d.members.map((m) => ({ ...m, sub: [m.names.length > 1 ? `also written ${m.names.slice(1).join("; ")}` : "", m.units.length ? `suite ${m.units.join(", ")}` : "", plural(m.n, "gift"), m.pac ? "PAC" : ""].filter(Boolean).join(" · ") }))} onPick={(m) => onOpenDonor?.(m.name)} color="var(--olive)" />
          <Bars title="Whom they gave to" note="Listed first: those that more than one of these organizations gave to." items={d.recipients.slice(0, 40).map((r) => ({ ...r, key: `${r.src}${r.rid}`, sub: [r.from > 1 ? `${r.from} of the ${d.members.length} gave` : "", r.src === "local" ? r.office || "county or city" : seat(r)].filter(Boolean).join(" · "), pick: r.src === "local" ? !!r.rid : r.office !== "PAC" }))} onPick={open} />
        </div>
        <div className="tx-panel" style={{ padding: 0, overflow: "hidden" }}><div className="fec-table-wrap" style={{ maxHeight: 460, overflowY: "auto" }}><table className="fec-table">
          <thead><tr><th>Date</th><th>From</th><th>Gave to</th><th style={{ textAlign: "right" }}>Amount</th></tr></thead>
          <tbody>{d.gifts.map((g, i) => <tr key={i}><td style={{ whiteSpace: "nowrap" }}>{g.date || "undated"}</td><td>{g.name}{g.unit && <span className="sub"> · suite {g.unit}</span>}</td><td>{g.to}<div className="sub">{g.src === "local" ? g.office || "county or city" : seat(g)}</div></td><td style={num}>{fmtUSD(g.amount)}</td></tr>)}</tbody></table></div></div>
        {d.giftCount > d.gifts.length && <div className="tx-note">The newest {fmtNum(d.gifts.length)} of {fmtNum(d.giftCount)} gifts are listed.</div>}
      </>}
    </Panel>
  );
}
