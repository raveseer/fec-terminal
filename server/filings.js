// New FEC filings by a campaign someone follows: what changed since the last look, in plain words.
const usd = (v) => `$${Math.round(Number(v)).toLocaleString("en-US")}`;
const idOf = (f) => String(f.file_number || f.sub_id || "");
export function filingText(f) {
  const form = String(f.form_type || "").toUpperCase(), what = String(f.document_description || f.report_type_full || "").trim().toLowerCase().replace(/(^|[\s-])\w/g, (c) => c.toUpperCase());
  if (/^F6/.test(form)) return "Sent the FEC a 48-hour notice of last-minute gifts of $1,000 or more";
  if (/^F3/.test(form)) return `${f.amendment_indicator === "A" ? "Corrected" : "Filed"} its ${what || "FEC"} report${f.total_receipts != null ? `: raised ${usd(f.total_receipts)}` : ""}${f.cash_on_hand_end_period != null ? `, ${usd(f.cash_on_hand_end_period)} on hand` : ""}`;
  if (/^F[12][A-Z]?$/.test(form)) return "Changed its registration with the FEC";
  return `Sent the FEC ${what || `form ${form || "unknown"}`}`;
}
// `before` is what the last look returned, or null the first time, when nothing is news
export function newFilings(list, before) {
  const all = (list || []).filter(idOf), seen = new Set(String(before || "").split(",")), kept = [...new Set([...all.map(idOf), ...seen])].filter(Boolean).slice(0, 60).join(",");
  return { news: before ? all.filter((f) => !seen.has(idOf(f))).slice(0, 6).map((f) => ({ ref: `fec-file:${idOf(f)}`, amount: Number(f.total_receipts) || null, detail: filingText(f) })) : [], remember: kept };
}
