// Marks, notes and deliveries: shown at once, then settled by the server's answer.

export function createProgress({ api, store, modeUrl, onError = () => {}, guideSetDelivered }) {
  let seq = 0; // progress requests sent
  let applied = 0; // the newest one whose summary is on screen
  let deliveredSeq = 0;
  const latest = new Map(); // key -> the newest request marking it
  const settled = new Map(); // key -> done or not on the server, while requests for it are out

  const withKey = (set, key, on) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };

  async function load() {
    const { ref } = store.get();
    const p = await api("GET", `${modeUrl()}/progress`);
    if (store.get().ref !== ref) return;
    applied = seq;
    store.set({
      found: new Set(p.done),
      summary: p.summary,
      reveal: p.reveal,
      delivered: p.delivered || {},
      sources: p.sources || {},
      notes: p.notes || {},
      steam: p.steam || { available: false, last_sync: null },
      save: p.save || { available: false, set_up: false, last_import: null },
    });
  }

  // The request's answer, or undefined after telling why it failed.
  async function put(path, body) {
    try {
      return await api("PUT", `${modeUrl()}/${path}`, body);
    } catch (err) {
      onError(err);
      return undefined;
    }
  }

  async function markDone(key, done) {
    const { ref, found } = store.get();
    if (!settled.has(key)) settled.set(key, found.has(key));
    const mine = ++seq;
    latest.set(key, mine);
    store.set({ found: withKey(found, key, done) });
    const answer = await put("progress", { item: key, done });
    if (store.get().ref !== ref) return Boolean(answer);
    if (answer) settled.set(key, done);
    const was = settled.get(key);
    if (latest.get(key) === mine) settled.delete(key);
    if (!answer) {
      if (latest.get(key) === mine) store.set({ found: withKey(store.get().found, key, was) });
      return false;
    }
    if (mine > applied) {
      applied = mine;
      const { reveal, ...summary } = answer;
      let next = store.get().found;
      // Entries done by their needs ("any 50 animals") follow the count.
      for (const [need, n] of Object.entries(summary.needs || {})) next = withKey(next, need, n.ticked || n.have >= n.want);
      const sources = { ...store.get().sources };
      delete sources[key];
      store.set({ found: next, summary, sources, ...(reveal ? { reveal } : {}) });
    }
    return true;
  }

  async function setReveal(level) {
    const { ref } = store.get();
    const answer = await put("settings", { reveal: level });
    if (answer && store.get().ref === ref) store.set({ reveal: answer.reveal });
    return Boolean(answer);
  }

  async function saveNote(key, text) {
    const { ref } = store.get();
    const answer = await put("notes", { item: key, text });
    if (answer && store.get().ref === ref) {
      const notes = { ...store.get().notes };
      if (answer.text) notes[key] = answer.text;
      else delete notes[key];
      store.set({ notes });
    }
    return Boolean(answer);
  }

  async function setDelivered(itemKey, ingredientId, count, qty) {
    const { ref, delivered: previous } = store.get();
    const delivered = guideSetDelivered(previous, itemKey, ingredientId, count, qty);
    const mine = ++deliveredSeq;
    store.set({ delivered });
    const answer = await put("settings", { delivered });
    if (mine === deliveredSeq && store.get().ref === ref) {
      if (!answer) store.set({ delivered: previous });
      else if (answer.delivered) store.set({ delivered: answer.delivered });
    }
    return Boolean(answer);
  }

  return { load, markDone, setReveal, saveNote, setDelivered };
}
