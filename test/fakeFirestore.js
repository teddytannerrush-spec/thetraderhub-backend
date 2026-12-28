// A small stand-in for the parts of Firestore the recorder uses, as strict as the real one about the things that usually go wrong:
// reads must come before writes, create() refuses an existing record, a transaction is all or nothing and is run again when something it read has changed.
const data = new Map(), copy = x => structuredClone(x);
const check = (v, where = '') => { if (typeof v === 'function' || typeof v === 'symbol') throw new Error('Not storable: ' + where); if (Array.isArray(v)) v.forEach(x => { if (Array.isArray(x)) throw new Error('Nested arrays are not supported: ' + where); check(x, where); }); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (!k || /^__.*__$/.test(k)) throw new Error('Bad field name: ' + k); check(x, where + '.' + k); } };
const strip = v => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, strip(x)])) : v;
const snap = path => { const r = data.get(path); return { exists: !!r, data: () => r && copy(r.v), ver: r ? r.n : 0 }; };
let n = 0, runs = 0; const tick = () => new Promise(r => setTimeout(r, 1));
const query = (col, wheres = [], order = null, max = Infinity) => ({
  where(f, op, v) { if (wheres.some(w => w[0] !== f)) throw new Error('This would need a composite index'); return query(col, [...wheres, [f, op, v]], order, max); },
  orderBy(f) { if (wheres.some(w => w[0] !== f)) throw new Error('This would need a composite index'); return query(col, wheres, f, max); },
  limit(m) { return query(col, wheres, order, m); },
  async get() { await tick(); let l = [...data].filter(([p]) => p.startsWith(col + '/')).map(([, r]) => r.v).filter(v => wheres.every(([f, op, x]) => v[f] !== undefined && (op === '==' ? v[f] === x : v[f] >= x))); if (order) l.sort((a, b) => a[order] - b[order]); l = l.slice(0, max).map(copy); return { docs: l.map(v => ({ data: () => v })) }; },
});
const d = {
  collection: col => ({ ...query(col), doc: id => { if (!id || /\//.test(id) || id.length > 1500) throw new Error('Bad record name: ' + id); const path = col + '/' + id; return { path, async get() { await tick(); return snap(path); } }; } }),
  async runTransaction(f) {
    for (let i = 0; i < 5; i++) {
      runs++; const seen = new Map(), writes = [];
      const out = await f({ async get(ref) { if (writes.length) throw new Error('Firestore transactions require all reads to be executed before all writes.'); await tick(); const s = snap(ref.path); seen.set(ref.path, s.ver); return s; },
        set(ref, v) { v = strip(v); check(v); writes.push([ref.path, copy(v)]); }, create(ref, v) { v = strip(v); check(v); writes.push([ref.path, copy(v), true]); } });
      await tick(); if ([...seen].some(([p, v]) => snap(p).ver !== v)) continue;
      for (const [p, , fresh] of writes) if (fresh && data.has(p)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
      for (const [p, v] of writes) data.set(p, { v, n: ++n });
      return out;
    }
    throw new Error('Too much contention');
  },
};
module.exports = { db: () => d };
