// The reader's conversation with the model server, against a stand-in on this machine.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

let script = [], asked = 0, aborted = 0, sent = [];
const unloaded = [];
const server = http.createServer((req, res) => {
  if (req.url === "/api/generate") { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { const j = JSON.parse(b); if (j.keep_alive === 0) unloaded.push(j.model); res.end("{}"); freed?.(); }); return; }
  if (req.url === "/api/show") { res.end(JSON.stringify({ capabilities: ["vision"] })); return; }
  const play = script[Math.min(asked++, script.length - 1)];
  res.on("close", () => { if (!res.writableEnded) aborted++; });
  let b = "";
  req.on("data", (d) => { b += d; });
  req.on("end", () => { sent.push(JSON.parse(b)); play(res); });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.OLLAMA_URL = `http://127.0.0.1:${server.address().port}`;
process.env.LOCAL_OCR_STALL_MS = "60";
let freed = null;
const { ask } = await import("../server/localread.js");
after(() => { server.closeAllConnections(); server.close(); });

const line = (content, extra = {}) => JSON.stringify({ message: { content }, ...extra }) + "\n";
const good = (text) => (res) => { const all = line(text.slice(0, 20)) + line(text.slice(20)) + line("", { done: true }); res.write(all.slice(0, 37)); setTimeout(() => res.end(all.slice(37)), 5); }; // split mid-line
const loops = (text) => (res) => { res.write(line(text)); const t = setInterval(() => res.write(line("\n          ".repeat(5))), 1); res.on("close", () => clearInterval(t)); };
const play = async (...s) => { script = s; asked = 0; aborted = 0; return ask("m", "read this"); };
const page = { page_type: "contributions", rows: [{ name: "LEE, ANN", amount: 50 }, { name: "RAY, BOB", amount: 75 }] };

test("an answer is put together from the stream", async () => {
  sent = [];
  assert.deepEqual(await play(good(JSON.stringify(page))), page);
  assert.equal(asked, 1);
  assert.equal("keep_alive" in sent[0], false, "keep_alive on a request can block every other model on the machine (ollama issue 19182)");
});

test("a model that writes blanks for ever is stopped and asked again", async () => {
  const t0 = Date.now();
  assert.deepEqual(await play(loops('{"page_type": "contributions", "rows": ['), good(JSON.stringify(page))), page);
  assert.equal(asked, 2);
  assert.ok(Date.now() - t0 < 3000);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(aborted, 1, "the endless request is closed, which ends the generation");
});

test("when every try loops, the entries before the loop are kept and marked", async () => {
  const cut = JSON.stringify(page).slice(0, -2) + ', {"name": "ORR, C';
  const out = await play(loops(cut));
  assert.equal(asked, 4);
  assert.deepEqual([out.rows.length, out.unfinished], [2, true]);
  await assert.rejects(play(loops("{")), /did not finish this page in 4 tries/);
});

test("other failures are not repeated four times", async () => {
  await assert.rejects(play((res) => res.end(line("", { error: "model not found" }))), /model not found/);
  assert.equal(asked, 1);
  await assert.rejects(play((res) => { res.statusCode = 500; res.end("no"); }), /HTTP 500/);
  assert.equal(asked, 1);
});

test("a model that cannot start because the other one holds the memory gets it", async () => {
  await play(good(JSON.stringify(page))); // "m" has been used
  unloaded.length = 0;
  script = [(res) => { freed = () => { freed = null; good(JSON.stringify(page))(res); }; }]; asked = 0; // answers only once something was unloaded
  assert.deepEqual(await ask("second", "read this"), page);
  assert.deepEqual([...new Set(unloaded)], ["m"], "only the reader's other model, never the one being asked");
  unloaded.length = 0;
  await play(good(JSON.stringify(page)));
  assert.equal(unloaded.length, 0, "nothing is unloaded when the answer starts in time");
});

test("a model shared with another program is asked with its own context size, and nothing is ever unloaded for it", async () => {
  sent = [];
  await play(good(JSON.stringify(page)));
  assert.equal(sent[0].options.num_ctx, 8192, "the reader's own models keep 8192");
  sent = []; script = [good(JSON.stringify(page))]; asked = 0;
  assert.deepEqual(await ask("theirs", "read this", null, { shared: true, numCtx: 24576 }), page);
  assert.equal(sent[0].options.num_ctx, 24576, "another size would make Ollama reload the model for both programs");
  assert.equal("keep_alive" in sent[0], false);
  // slow to start (the other program is using it): with a model of our own this unloaded the other one
  unloaded.length = 0;
  script = [(res) => setTimeout(() => good(JSON.stringify(page))(res), 200)]; asked = 0; // 200 ms, more than three stall intervals
  assert.deepEqual(await ask("theirs", "read this", null, { shared: true, numCtx: 24576 }), page);
  assert.equal(unloaded.length, 0, "any model in memory may be the other program's");
});

test("a connection that keeps dropping is reported as the connection, not as a bad page", async () => {
  await assert.rejects(play((res) => res.destroy()), (e) => e.network === true);
  assert.equal(asked, 2);
});
