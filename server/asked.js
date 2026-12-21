// Reports someone asked the reader for by hand ("Read again", an upload): they go ahead of the
// background queue. The list used to live only in memory, so a restart in the middle of a long
// batch dropped what was left of it. It is kept in the settings table now, with a count of what is
// done. A report leaves the list only once its reading has finished, so one that a restart cut
// short is still first in line afterwards.
export function createAsked({ get, set, key = "localReadAsked", now = () => Date.now() }) {
  const blank = () => ({ ids: [], total: 0, done: 0, failed: 0, since: null });
  const count = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : 0);
  function load() {
    try {
      const j = JSON.parse(get(key) || "null");
      if (!j || !Array.isArray(j.ids)) return blank();
      const ids = [...new Set(j.ids.filter((x) => typeof x === "string" && x))], done = count(j.done), failed = count(j.failed);
      return { ids, done, failed, total: Math.max(count(j.total), ids.length + done + failed), since: count(j.since) || null };
    } catch { return blank(); }
  }
  let st = load();
  const save = () => { try { set(key, JSON.stringify(st)); } catch { /* still held in memory */ } };
  return {
    get length() { return st.ids.length; },
    list: () => [...st.ids],
    next: () => st.ids[0] ?? null, // it stays in the list until finish()
    // false = already waiting. A batch starts when a report joins an empty list: the counts begin again.
    add(id) {
      if (typeof id !== "string" || !id || st.ids.includes(id)) return false;
      if (!st.ids.length) st = { ...blank(), since: now() };
      st.ids.push(id); st.total++;
      save();
      return true;
    },
    // read (ok) or given up on (not ok): either way it is no longer waiting
    finish(id, ok = true) {
      const i = st.ids.indexOf(id);
      if (i < 0) return false;
      st.ids.splice(i, 1);
      if (ok) st.done++; else st.failed++;
      save();
      return true;
    },
    // could not be read just now (the model did not answer): to the back of the line, still waiting
    later(id) {
      const i = st.ids.indexOf(id);
      if (i < 0 || st.ids.length < 2) return;
      st.ids.push(st.ids.splice(i, 1)[0]);
      save();
    },
    status: () => ({ waiting: st.ids.length, total: st.total, done: st.done, failed: st.failed, since: st.since }),
  };
}
