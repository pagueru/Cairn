// Marks, notes and deliveries: shown at once, then settled by the server's answer.

export function createProgress({ api, store, modeUrl, onError = () => {}, guideSetDelivered }) {
  let seq = 0; // progress requests sent
  let applied = 0; // the newest one whose summary is on screen
  let noteSeq = 0; // notes saved
  let deliveredSeq = 0;
  const latest = new Map(); // key -> the newest request marking it
  const settled = new Map(); // key -> done or not on the server, while requests for it are out
  const marking = new Set(); // marks not answered yet
  let deliveries = Promise.resolve(); // one delivery is written at a time
  const latestDelivery = new Map(); // item and ingredient -> the newest write of it
  const deliveredOnServer = new Map(); // the same -> count there, while writes of it are out

  const withKey = (set, key, on) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };

  async function load() {
    const { ref } = store.get();
    let p;
    // An answer asked for before a mark or delivery would undo it: ask again.
    for (;;) {
      // Counted before waiting: one made meanwhile is not in what is being waited for.
      const marks = seq;
      const delivered = deliveredSeq;
      const noted = noteSeq;
      await Promise.all([...marking, deliveries]);
      p = await api("GET", `${modeUrl()}/progress`);
      if (store.get().ref !== ref) return;
      if (marks === seq && delivered === deliveredSeq && noted === noteSeq) break;
    }
    applied = seq;
    const next = {
      found: new Set(p.done),
      summary: p.summary,
      reveal: p.reveal,
      delivered: p.delivered || {},
      sources: p.sources || {},
      notes: p.notes || {},
      steam: p.steam || { available: false, last_sync: null },
      save: p.save || { available: false, set_up: false, last_import: null },
    };
    // What did not change stays as it is: a redraw would drop what is being typed.
    const text = (value) => JSON.stringify(value instanceof Set ? [...value].sort() : value);
    const now = store.get();
    store.set(Object.fromEntries(Object.entries(next).filter(([key, value]) => text(value) !== text(now[key]))));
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
    const request = put("progress", { item: key, done });
    marking.add(request);
    const answer = await request;
    marking.delete(request);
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
    noteSeq += 1; // settled: a progress answer asked for earlier may not have it
    if (answer && store.get().ref === ref) {
      const notes = { ...store.get().notes };
      if (answer.text) notes[key] = answer.text;
      else delete notes[key];
      store.set({ notes });
    }
    return Boolean(answer);
  }

  // The server replaces the whole map, so each write starts from the server's current one: another
  // tab's deliveries stay.
  async function setDelivered(itemKey, ingredientId, count, qty) {
    const { ref, delivered: previous } = store.get();
    const url = modeUrl();
    const id = `${itemKey}\n${ingredientId}`;
    const change = (map, n) => guideSetDelivered(map, itemKey, ingredientId, n, qty);
    const mine = ++deliveredSeq;
    latestDelivery.set(id, mine);
    if (!deliveredOnServer.has(id)) deliveredOnServer.set(id, previous[itemKey]?.[ingredientId] || 0);
    store.set({ delivered: change(previous, count) });
    const write = deliveries.then(async () => {
      try {
        const { delivered } = await api("GET", `${url}/progress`);
        return await api("PUT", `${url}/settings`, { delivered: change(delivered || {}, count) });
      } catch (err) {
        onError(err);
        return undefined;
      }
    });
    deliveries = write;
    const answer = await write;
    if (answer) deliveredOnServer.set(id, count);
    const was = deliveredOnServer.get(id);
    const newest = latestDelivery.get(id) === mine;
    if (newest) deliveredOnServer.delete(id);
    if (store.get().ref !== ref) return Boolean(answer);
    if (!answer) {
      if (newest) store.set({ delivered: change(store.get().delivered, was) });
    } else if (mine === deliveredSeq && answer.delivered) store.set({ delivered: answer.delivered });
    return Boolean(answer);
  }

  return { load, markDone, setReveal, saveNote, setDelivered };
}
