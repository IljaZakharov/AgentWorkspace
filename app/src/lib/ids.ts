const counters = new Map<string, number>();

export function nextId(prefix = 'id') {
  const next = (counters.get(prefix) || 0) + 1;
  counters.set(prefix, next);
  return `${prefix}-${Date.now().toString(36)}-${next.toString(36)}`;
}

export function resetIdsForTests() {
  counters.clear();
}
