const collections = new Set(['characters', 'locations', 'timeline', 'notes', 'rules', 'subEvents', 'dividers']);
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export function mergeLoreWorld(base, local, remote) {
  const conflicts = [];
  const merge = (before, next, saved, path = []) => {
    if (equal(next, before)) return structuredClone(saved);
    if (equal(saved, before) || equal(next, saved)) return structuredClone(next);
    if (path.at(-1) === 'updatedAt') return Math.max(Number(next) || 0, Number(saved) || 0);
    if (collections.has(path.at(-1)) && Array.isArray(next) && Array.isArray(saved)) {
      const previous = new Map((before || []).map(item => [item.id, item]));
      const left = new Map(next.map(item => [item.id, item])), right = new Map(saved.map(item => [item.id, item]));
      return [...new Set([...right.keys(), ...left.keys()])].map(id => merge(previous.get(id), left.get(id), right.get(id), [...path, id])).filter(item => item !== undefined);
    }
    if (next && saved && !Array.isArray(next) && !Array.isArray(saved) && typeof next === 'object' && typeof saved === 'object') {
      return Object.fromEntries([...new Set([...Object.keys(before || {}), ...Object.keys(saved), ...Object.keys(next)])]
        .map(key => [key, merge(before?.[key], next[key], saved[key], [...path, key])]).filter(([, value]) => value !== undefined));
    }
    conflicts.push(path.join('.'));
    return structuredClone(next);
  };
  return { value: merge(base, local, remote), conflicts };
}
