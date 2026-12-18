// One Ollama model for everything, taken from another program on the same machine: which model,
// which context size, and when background work has to wait. The other program and Ollama are stood in
// for; nothing here touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fec-shared-"));
const { createShared, pickName, validUrl } = await import("../server/sharedmodel.js");

const THEIRS = "http://host.docker.internal:8722/api/models", OLLAMA = "http://ollama.test";
const GB = 1e9;
// a world with settings, a clock, the other program's answer and what Ollama has in memory
function world({ settings = { sharedModelUrl: THEIRS }, env = {} } = {}) {
  const w = { settings: { ...settings }, t: 1_000_000, theirs: { current: "qwen4:35b" }, ps: [], asked: [] };
  const fetchFn = async (url) => {
    w.asked.push(url);
    const body = url.startsWith(OLLAMA) ? (w.ps === null ? null : { models: w.ps }) : w.theirs;
    if (body === null) throw new Error("connect ECONNREFUSED");
    if (body === 500) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  };
  w.shared = createShared({ get: (k) => w.settings[k] ?? null, set: (k, v) => { w.settings[k] = v; return true; }, fetchFn, now: () => w.t, ollamaUrl: OLLAMA, env });
  return w;
}

test("the name is read from `current` or `model`, and nothing else is taken for one", () => {
  assert.equal(pickName({ current: "qwen4:35b-a3b-q4_K_M", default: "other" }), "qwen4:35b-a3b-q4_K_M");
  assert.equal(pickName({ model: "gemma4:26b-a4b" }), "gemma4:26b-a4b");
  assert.equal(pickName({ current: "", model: "llama3.1:8b" }), "llama3.1:8b");
  for (const bad of [null, {}, { current: 7 }, { current: "two words" }, { current: "a".repeat(101) }, { current: "x; rm -rf" }]) assert.equal(pickName(bad), null);
  assert.equal(validUrl("http://host.docker.internal:8722/api/models"), true);
  for (const bad of ["", "ftp://x/y", "host:8722", "javascript:alert(1)", `http://x/${"a".repeat(300)}`]) assert.equal(validUrl(bad), false);
});

test("with no address nothing is shared and nothing is asked", async () => {
  const w = world({ settings: {} });
  assert.equal(await w.shared.model(), null);
  assert.equal(w.shared.current(), null);
  assert.deepEqual(await w.shared.options("gemma4:26b-a4b"), {}, "an app with models of its own sends what it always sent");
  assert.equal(await w.shared.busyWith(), null);
  assert.deepEqual(w.asked, []);
  assert.equal(world({ settings: {}, env: { SHARED_MODEL_URL: THEIRS } }).shared.url(), THEIRS, "the address may come from the environment");
  assert.equal(world({ settings: { sharedModelUrl: "" }, env: { SHARED_MODEL_URL: THEIRS } }).shared.url(), "", "an address cleared in Admin stays off");
});

test("the other program's model is used, remembered across a restart, and a switch there is followed", async () => {
  const w = world();
  assert.equal(await w.shared.model(), "qwen4:35b");
  assert.equal(JSON.parse(w.settings.sharedModelLast).model, "qwen4:35b");
  await w.shared.model();
  assert.equal(w.asked.length, 1, "not asked again within the minute");

  w.theirs = { current: "qwen5:40b" }; // the other program switches
  w.t += 61_000;
  assert.equal(await w.shared.model(), "qwen5:40b");
  assert.equal(w.shared.current(), "qwen5:40b");

  const again = createShared({ get: (k) => w.settings[k] ?? null, set: () => true, fetchFn: async () => { throw new Error("down"); }, now: () => w.t, ollamaUrl: OLLAMA, env: {} });
  assert.equal(again.current(), "qwen5:40b", "known at once after a restart, before the other program has answered");
});

test("a missed or useless answer keeps the last name, and says what went wrong", async () => {
  const w = world();
  await w.shared.model();
  for (const [theirs, error] of [[null, /ECONNREFUSED/], [500, /HTTP 500/], [{ current: "not a name!" }, /names no model/], [{}, /names no model/]]) {
    w.theirs = theirs; w.t += 61_000;
    assert.equal(await w.shared.model(), "qwen4:35b");
    assert.match(w.shared.status().error, error);
  }
  w.theirs = { current: "qwen4:35b" }; w.t += 61_000;
  await w.shared.model();
  assert.equal(w.shared.status().error, null);

  const never = world(); never.theirs = null;
  assert.equal(await never.shared.model(), null, "an address that never answered shares nothing: the app keeps its own models");
});

test("a name learned from one address is not used for another", async () => {
  const w = world();
  await w.shared.model();
  w.settings.sharedModelUrl = "http://elsewhere.test/model";
  assert.equal(w.shared.current(), null);
  w.settings.sharedModelUrl = "";
  assert.equal(w.shared.current(), null, "switched off");
});

test("the shared model is asked with the context size it is loaded with", async () => {
  const w = world();
  await w.shared.model();
  w.ps = [{ name: "qwen4:35b", size: 37 * GB, context_length: 24576 }, { name: "nomic-embed-text:latest", size: 0.3 * GB, context_length: 2048 }];
  assert.deepEqual(await w.shared.options("qwen4:35b"), { num_ctx: 24576 });
  w.ps[0].context_length = 32768; // the other program reloaded it with a larger one
  assert.deepEqual(await w.shared.options("qwen4:35b"), { num_ctx: 32768 });
  w.ps = [];
  assert.deepEqual(await w.shared.options("qwen4:35b"), { num_ctx: 24576 }, "not loaded: the usual size");
  w.settings.sharedModelCtx = "16384";
  assert.deepEqual(await w.shared.options("qwen4:35b"), { num_ctx: 16384 });
  w.ps = null; // Ollama does not say
  assert.deepEqual(await w.shared.options("qwen4:35b"), { num_ctx: 16384 });
  assert.deepEqual(await w.shared.options("gemma4:26b-a4b"), {}, "only the shared model gets a size from here");
});

test("background work waits while Ollama holds a different large model for someone else", async () => {
  const w = world();
  await w.shared.model();
  const ours = ["gemma4:26b-a4b", "qwen3.8:27b"];
  w.ps = [{ name: "qwen4:35b", size: 37 * GB, context_length: 24576 }];
  assert.equal(await w.shared.busyWith(ours), null, "the shared model is in memory: go ahead");
  w.ps = [];
  assert.equal(await w.shared.busyWith(ours), null, "nothing in memory: loading it pushes nobody out");
  w.ps = [{ name: "qwen3.6:35b-a3b-mtp-q4_K_M", size: 22.6 * GB, context_length: 24576 }];
  assert.equal(await w.shared.busyWith(ours), "qwen3.6:35b-a3b-mtp-q4_K_M", "the other program's second model is working: wait");
  w.ps.push({ name: "qwen4:35b", size: 37 * GB, context_length: 24576 });
  assert.equal(await w.shared.busyWith(ours), null, "both fit: go ahead");
  w.ps = [{ name: "nomic-embed-text:latest", size: 0.3 * GB, context_length: 2048 }];
  assert.equal(await w.shared.busyWith(ours), null, "a small embedding model is not worth waiting for");
  w.ps = [{ name: "gemma4:26b-a4b", size: 16 * GB, context_length: 8192 }, { name: "qwen3.8:27b", size: 22 * GB, context_length: 8192 }];
  assert.equal(await w.shared.busyWith(ours), null, "this app's own models from before the switch are nobody else's");
  w.ps = null;
  assert.equal(await w.shared.busyWith(ours), null, "Ollama does not say: do not wait for ever on a guess");
});
