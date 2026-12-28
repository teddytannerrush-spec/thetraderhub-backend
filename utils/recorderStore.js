// Storage for the group recorder: one state record, and one record per saved post or edit.
//   firestore()  production.   memory()  the same behaviour in plain objects, for tests.
// Collections (closed to every browser by firestore.rules; only this server can open them):
//   recorder/state           groups, linked helpers, missing post numbers, webhook address
//   recorderPosts/{key}      one saved post or edit. Never changed or deleted once written.

const EMPTY = { chats: {}, helpers: [], linkCode: null, hook: null, lastContact: 0, bot: null, problems: 0 };
const POSTS = 'recorderPosts';
const newest = list => list.sort((a, b) => a.saved - b.saved).pop() || null;

function firestore() {
  const { getDb } = require('./firebase');
  const stateRef = d => d.collection('recorder').doc('state');
  return {
    async state() { const s = await stateRef(getDb()).get(); return { ...EMPTY, ...(s.exists ? s.data() : {}) }; },
    /** Save one post (or none) and update the state together: both happen or neither does. A post already saved is left alone. */
    async commit(event, change) {
      const d = getDb();
      return d.runTransaction(async tx => {
        const ref = event && d.collection(POSTS).doc(event.key), had = await tx.get(stateRef(d)), dup = ref && await tx.get(ref);
        const isNew = !!ref && !dup.exists, next = change({ ...EMPTY, ...(had.exists ? had.data() : {}) }, isNew);
        if (isNew) tx.create(ref, event);
        tx.set(stateRef(d), next);
        return { isNew, state: next };
      });
    },
    /** The last saved version of one post. */
    async latest(msg) { const s = await getDb().collection(POSTS).where('msg', '==', msg).get(); return newest(s.docs.map(x => x.data())); },
    async since(ms, limit) { const s = await getDb().collection(POSTS).where('saved', '>=', ms).orderBy('saved').limit(limit).get(); return s.docs.map(x => x.data()); },
  };
}

function memory() {
  const copy = x => structuredClone(x), posts = new Map();
  let state = {}, down = false;
  const up = () => { if (down) throw new Error('storage is down'); };
  return {
    fail(v) { down = v; }, posts,
    async state() { up(); return copy({ ...EMPTY, ...state }); },
    async commit(event, change) {
      up();
      const isNew = !!event && !posts.has(event.key), next = change(copy({ ...EMPTY, ...state }), isNew);
      if (isNew) posts.set(event.key, copy(event));
      state = copy(next);
      return { isNew, state: copy(next) };
    },
    async latest(msg) { up(); return newest([...posts.values()].filter(p => p.msg === msg).map(copy)); },
    async since(ms, limit) { up(); return [...posts.values()].filter(p => p.saved >= ms).sort((a, b) => a.saved - b.saved).slice(0, limit).map(copy); },
  };
}

module.exports = { firestore, memory };
