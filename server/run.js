// Starts the server as a child process and records why it ended.
//
// In December 2026 the server process vanished once during a long filed-report load and Docker
// restarted it: no error, no log line, so no way to tell a native crash from a kill. As PID 1 the
// server cannot report its own death; this small parent can. An unexpected end is written to the
// container log and to data/exits.log (which survives a rebuild), and the server raises an alert
// about it when it comes back up. The exit code is passed on, so Docker's restart policy still applies.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const child = spawn(process.execPath, [fileURLToPath(new URL("./index.js", import.meta.url))], { stdio: "inherit" });
let asked = false; // a stop someone asked for (docker stop, a rebuild) is not a crash
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { asked = true; child.kill(sig); });
child.on("error", (e) => { console.error(`[exit] the server could not be started: ${e.message}`); process.exit(1); });
child.on("exit", (code, signal) => {
  if (!asked && (signal || code)) {
    const line = JSON.stringify({ at: Date.now(), when: new Date().toISOString(), signal: signal || null, code: code ?? null });
    console.error(`[exit] the server ended unexpectedly: ${signal ? `signal ${signal}` : `exit code ${code}`}`);
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.appendFileSync(path.join(DATA_DIR, "exits.log"), line + "\n"); } catch { /* the log line above still stands */ }
  }
  process.exit(code ?? 1);
});
