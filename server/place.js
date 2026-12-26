// The counties a Tennessee page asked for: counties=Knox|Blount, as picked on the map (src/place.js).
// Names as given, each once, at most 95. An empty list is all of Tennessee.
export const countiesOf = (v) => [...new Set((typeof v === "string" ? v : "").split("|").map((s) => s.trim().replace(/ county$/i, "")).filter(Boolean))].slice(0, 95);
// the SQL for "this column is one of them", and its one argument
export const IN_COUNTIES = (col) => `${col} IN (SELECT value FROM json_each(?))`;
