// The app's one period. Every page reads the same two-year cycle (or every year on file), chosen with the
// picker in the top bar, so a figure on one page covers the same years as the same figure on another.
// A cycle is named by the even year it ends in, as the FEC names them: "2026" is 2025 and 2026.
import { useEffect, useState, useSyncExternalStore } from "react";
import { fmtUSD, fmtNum, getJSON } from "./lib.js";

const KEY = "fec-cycle", NOW = new Date().getFullYear();
export const currentCycle = String(NOW + (NOW % 2));
const valid = (c) => c === "" || (/^(19|20)\d\d$/.test(c) && Number(c) % 2 === 0);
let value = (() => { try { const v = localStorage.getItem(KEY); return v != null && valid(v) ? v : currentCycle; } catch { return currentCycle; } })();
const subs = new Set();
export const getCycle = () => value;
export function setCycle(c) {
  const v = String(c ?? "");
  if (!valid(v) || v === value) return;
  value = v;
  try { localStorage.setItem(KEY, v); } catch { /* private mode: kept for this visit */ }
  for (const f of subs) f();
}
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
// [cycle, setCycle]: "" means every year on file
export const useCycle = () => [useSyncExternalStore(subscribe, getCycle), setCycle];
export const years = (c) => `${Number(c) - 1}–${c}`;
export const periodDates = (c) => (c ? `January 1, ${Number(c) - 1} to December 31, ${c}` : "every year on file here");
export const periodText = (c) => (c ? years(c) : "all years on file");

// The label beside a figure: the period it covers. `cycle` is what the figures actually cover, which a page
// passes when it differs from the app's period (a page that shows one cycle at a time, or has nothing for it).
export function Period({ cycle, note, plain }) {
  const [app] = useCycle(), c = cycle === undefined ? app : String(cycle ?? ""), differs = cycle !== undefined && c !== app;
  return (
    <span className={plain ? "sub" : "tx-pill"} style={plain ? undefined : { borderColor: "var(--line)", color: "var(--muted)", whiteSpace: "normal" }} title={`These figures cover ${periodDates(c)}. Change the period at the top of the page.`}>
      Period: <b style={{ color: "var(--bone)", fontWeight: 600 }}>{periodText(c)}</b>{differs && <> · not {periodText(app)}</>}{note && <> · {note}</>}
    </span>
  );
}
// Stands where a page used to have its own cycle list. It only says which period the page shows; `list` is
// the cycles the page has, so it can say when there is nothing here for the app's period.
export function Cycle({ value, list, all }) {
  const [app] = useCycle(), shown = value ?? app, has = !list || !shown || list.includes(shown);
  return <Period cycle={shown} note={!has ? "nothing on file here for these years" : all === "" && !app ? "this page shows one cycle at a time" : ""} />;
}

// the picker in the top bar
const FALLBACK = Array.from({ length: 12 }, (_, i) => String(Number(currentCycle) - 2 * i));
export function CyclePicker() {
  const [cycle, set] = useCycle(), [list, setList] = useState(null);
  useEffect(() => { let live = true; getJSON("/api/periods").then((d) => live && d.ready && setList(d.cycles.map((c) => c.cycle))).catch(() => {}); return () => { live = false; }; }, []);
  const options = [...new Set([currentCycle, ...(list || FALLBACK), cycle].filter(Boolean))].sort().reverse();
  return (
    <label className="app-period" title="The period every page shows: one two-year election cycle, or every year on file">
      <span>Period</span>
      <select value={cycle} onChange={(e) => set(e.target.value)} aria-label="Period for every page">
        <option value="">All years</option>
        {options.map((c) => <option key={c} value={c}>{years(c)}</option>)}
      </select>
    </label>
  );
}

// ---- the stored figures for accounts (server/rollup.js), in the app's period ----
// accounts: ["tn:1234", "fec:C00123456", "local:…"]. Returns { d, err }: d.sum, d.accounts, d.period.
export function useRollup(accounts) {
  const [cycle] = useCycle(), ids = (accounts || []).filter(Boolean).join(","), [s, setS] = useState({ d: null, err: null });
  useEffect(() => {
    if (!ids) { setS({ d: null, err: null }); return undefined; }
    let live = true, timer = null;
    const ask = () => getJSON(`/api/rollup?ids=${encodeURIComponent(ids)}&cycle=${cycle}`).then((d) => live && setS({ d, err: null }))
      .catch((e) => { if (!live) return; setS({ d: null, err: e.message }); if (/being built/.test(e.message)) timer = setTimeout(ask, 20_000); });
    ask();
    return () => { live = false; clearTimeout(timer); };
  }, [ids, cycle]);
  return s;
}
// the stored figures for one or more accounts, with the period they cover: the block other pages drop in
export function StoredFigures({ accounts, compact, note = "the stored figures every page shows for this account" }) {
  const { d } = useRollup(accounts);
  if (!d) return null;
  return <div style={{ margin: "8px 0" }}><Period cycle={d.period.cycle} note={note} /><RollFigures roll={d.sum} compact={compact} /></div>;
}
// The two measures, always under the same names: what the reports state, and what is listed by name here.
export function RollFigures({ roll, compact }) {
  if (!roll) return null;
  const cell = (label, value, sub, title) => <div className="tx-kpi" title={title} style={compact ? { padding: "8px 10px" } : undefined}><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div>;
  const paper = roll.listed ? `${fmtNum(roll.reports)} of ${fmtNum(roll.listed)} reports read` : "no reports on file", reported = roll.reportedIn != null || roll.reportedOut != null;
  return (
    <div className="tx-kpis" style={{ margin: "8px 0" }}>
      {cell("Raised, reports say", reported ? fmtUSD(roll.reportedIn ?? 0) : "—", paper, "Total receipts as the account's own reports state them. An amended report replaces the one it amends. A report counts in the cycle of the year it is named for, and a year-end report runs into mid-January, so the first days of an odd year can sit in the cycle before here while the gifts listed by name sit in this one.")}
      {cell("Raised, listed by name", fmtUSD(roll.itemizedIn), `${fmtNum(roll.gifts)} gifts on file`, "Gifts listed by name that are stored here. Small gifts are often reported only as a sum, so this is usually less than what the reports say.")}
      {cell("Spent, reports say", reported ? fmtUSD(roll.reportedOut ?? 0) : "—", roll.cash != null ? `${fmtUSD(roll.cash)} on hand at the last report` : paper, "Total disbursements as the account's own reports state them.")}
      {cell("Spent, listed by name", fmtUSD(roll.itemizedOut), `${fmtNum(roll.payments)} payments on file`, "Payments listed by name that are stored here.")}
      {roll.waiting > 0 && cell("Waiting for review", fmtUSD(roll.waitingIn + roll.waitingOut), `${fmtNum(roll.waiting)} rows, in no total`, "Rows read from scanned reports that have not been checked yet. They count toward nothing until approved.")}
    </div>
  );
}
