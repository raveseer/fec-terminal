#!/usr/bin/env node
// Draws the two small maps the results pages use, once, from the us-atlas package (the Census Bureau's
// shapes at 1:10,000,000), and writes them as plain SVG paths:
//   src/maps/us-states.json     every state, already laid out on a 975 x 610 page (Alaska and Hawaii moved in)
//   src/maps/tn-counties.json   Tennessee's 95 counties
// Run it again only if the shapes change:  node scripts/make-maps.js
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { feature } from "topojson-client";

const require = createRequire(import.meta.url), here = path.dirname(fileURLToPath(import.meta.url)), out = path.join(here, "..", "src", "maps");
fs.mkdirSync(out, { recursive: true });
const ABBR = { "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH",
  "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV", "55": "WI", "56": "WY" };
const rings = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []).flat();
const draw = (g, px) => rings(g).map((ring) => ring.map((c, i) => { const [x, y] = px(c); return `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`; }).join("") + "Z").join("");
// the middle of a shape's largest ring, for a label
const middle = (g, px) => { const big = rings(g).sort((a, b) => b.length - a.length)[0] || []; const p = big.map(px), n = p.length || 1; return [p.reduce((a, c) => a + c[0], 0) / n, p.reduce((a, c) => a + c[1], 0) / n].map((v) => Math.round(v * 10) / 10); };

// ---- the states, on the package's own Albers page ----
const us = require("us-atlas/states-albers-10m.json"), same = (c) => c;
const states = feature(us, us.objects.states).features.filter((f) => ABBR[f.id]).map((f) => ({ id: ABBR[f.id], name: f.properties.name, d: draw(f.geometry, same), at: middle(f.geometry, same) })).sort((a, b) => a.id.localeCompare(b.id));
fs.writeFileSync(path.join(out, "us-states.json"), JSON.stringify({ width: 975, height: 610, source: "us-atlas 3 (U.S. Census Bureau cartographic boundaries, 1:10,000,000)", states }));

// ---- Tennessee's counties, from longitude and latitude, squeezed east to west by the cosine of the state's latitude ----
const all = require("us-atlas/counties-10m.json"), tn = feature(all, all.objects.counties).features.filter((f) => String(f.id).startsWith("47"));
const pts = tn.flatMap((f) => rings(f.geometry).flat()), lon = pts.map((p) => p[0]), lat = pts.map((p) => p[1]);
const west = Math.min(...lon), east = Math.max(...lon), south = Math.min(...lat), north = Math.max(...lat), k = Math.cos(((south + north) / 2) * Math.PI / 180);
const W = 960, scale = (W - 16) / ((east - west) * k), H = Math.ceil((north - south) * scale + 16);
const px = ([x, y]) => [8 + (x - west) * k * scale, 8 + (north - y) * scale];
const counties = tn.map((f) => ({ fips: String(f.id).slice(2), name: f.properties.name, d: draw(f.geometry, px), at: middle(f.geometry, px) })).sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(path.join(out, "tn-counties.json"), JSON.stringify({ width: W, height: H, source: "us-atlas 3 (U.S. Census Bureau cartographic boundaries, 1:10,000,000)", counties }));
console.log(`${states.length} states, ${counties.length} Tennessee counties → ${out}`);
