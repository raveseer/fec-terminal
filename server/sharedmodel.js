// One Ollama model for everything this app asks, taken from another program on the same machine.
//
// Two large models do not fit in memory together: while this app's PDF reader held its own two, the
// other program's model could not load for an hour (2026-12-18, 3:43 to 4:47 am). And Ollama reloads
// a model whenever a request names a different context size — checked on Ollama 0.40.21: a request
// with another num_ctx, or with none at all, reloads it. So sharing a model means three things:
//   1. ask the other program which model it uses, and use that one for every request here
//      (analysis text, the Ask AI agent, the PDF reader), so a switch there is followed here;
//   2. send the context size the model is loaded with, so no request of ours reloads it;
//   3. background work waits while Ollama holds a different large model for someone else, so this
//      app never pushes another program's model out of memory.
//
// The address is the setting `sharedModelUrl` (Admin), or SHARED_MODEL_URL. It must answer JSON with
// the model's name under `current` (or `model`). With no address nothing here applies: each part of
// the app uses the model chosen for it, as before.
import { settingGet, settingSet } from "./db.js";

const NAME = /^[\w.:\-/]{1,100}$/;
const FRESH_MS = 60_000;   // how long an answer from the other program is taken as current
const SMALL = 4e9;         // a model under 4 GB (an embedding model) is not worth waiting for
export const pickName = (j) => { for (const k of ["current", "model"]) if (typeof j?.[k] === "string" && NAME.test(j[k])) return j[k]; return null; };
export const validUrl = (u) => { try { const x = new URL(u); return (x.protocol === "http:" || x.protocol === "https:") && u.length <= 300; } catch { return false; } };

export function createShared({ get = settingGet, set = settingSet, fetchFn = (...a) => fetch(...a), now = Date.now,
  ollamaUrl = (process.env.OLLAMA_URL || "http://host.docker.internal:11434").replace(/\/$/, ""), env = process.env } = {}) {
  let last = (() => { try { return JSON.parse(get("sharedModelLast") || "null") || {}; } catch { return {}; } })(); // { url, model, at }
  let error = null, checkedAt = 0, running = null;
  const url = () => { const s = get("sharedModelUrl"); return String(s != null ? s : env.SHARED_MODEL_URL || "").trim(); };
  const ctxDefault = () => Number(get("sharedModelCtx")) || Number(env.SHARED_MODEL_CTX) || 24576;
  const json = async (address, ms) => { const r = await fetchFn(address, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };

  // Ask the other program. A failure keeps the last name it gave: one missed answer is not a switch.
  async function refresh() {
    const u = url();
    if (!u) { error = null; return null; }
    running ||= (async () => {
      try {
        const name = pickName(await json(u, 4000));
        if (!name) throw new Error("the answer names no model");
        if (last.url !== u || last.model !== name) { if (last.url === u && last.model) console.log(`[model] the shared model changed from ${last.model} to ${name}`); set("sharedModelLast", JSON.stringify({ url: u, model: name, at: now() })); }
        last = { url: u, model: name, at: now() };
        error = null;
      } catch (e) { error = e.name === "TimeoutError" ? "no answer in 4 seconds" : e.message; }
      finally { checkedAt = now(); running = null; }
    })();
    await running;
    return current();
  }
  // The last name the other program gave (kept across restarts), or null when no address is set.
  function current() { const u = url(); return u && last.url === u && last.model ? last.model : null; }
  async function model() { if (url() && now() - checkedAt > FRESH_MS) await refresh(); return current(); }

  // What Ollama has in memory now: [{ name, size, ctx }], or null if it did not say.
  async function loaded() {
    try { return ((await json(`${ollamaUrl}/api/ps`, 3000))?.models || []).map((m) => ({ name: m.name || m.model, size: Number(m.size) || 0, ctx: Number(m.context_length) || 0 })); }
    catch { return null; }
  }
  // The context size to send with `name`: the one it is loaded with, else the usual one.
  async function numCtx(name) { const hit = (await loaded())?.find((m) => m.name === name); return hit?.ctx > 0 ? hit.ctx : ctxDefault(); }
  // Request options for `name`: only the shared model gets a context size from here.
  async function options(name) { return name && name === current() ? { num_ctx: await numCtx(name) } : {}; }
  // A different large model someone else has in memory while the shared one is not loaded: loading
  // ours would push theirs out. `ours` are models this app itself used before the switch.
  async function busyWith(ours = []) {
    const name = current(), list = name ? await loaded() : null;
    if (!list || list.some((m) => m.name === name)) return null;
    return list.find((m) => m.size >= SMALL && !ours.includes(m.name))?.name || null;
  }
  const status = () => ({ url: url(), model: current(), at: last.url === url() ? last.at || null : null, checkedAt: checkedAt || null, error, ctxDefault: ctxDefault() });
  return { url, refresh, current, model, loaded, numCtx, options, busyWith, status };
}

export const shared = createShared();
