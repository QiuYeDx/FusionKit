import path from 'node:path';

/** Show only the shortest distinguishing suffix. No root, drive, UNC host or absolute path goes into a row. */
export function folderHints(inputs: { id: string; path: string }[]) {
  type Source = { ids: string[]; folders: string[] };
  const groups = new Map<string, Map<string, Source>>();
  const result = new Map<string, string>();
  for (const input of inputs) {
    // A user and an agent can intentionally have several tasks for the very same input.
    // Only distinct paths require disambiguation. Never expand the path simply to number jobs.
    const name = path.basename(input.path).normalize().toLowerCase();
    const normalized = path.normalize(input.path);
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    const sources = groups.get(name) ?? new Map<string, Source>();
    if (!sources.has(key)) {
      const parts = path.dirname(normalized).slice(path.parse(normalized).root.length).split(path.sep).filter(Boolean);
      sources.set(key, { ids: [], folders: parts.slice(-6) });
    }
    sources.get(key)!.ids.push(input.id);
    groups.set(name, sources);
  }
  for (const sources of groups.values()) {
    if (sources.size < 2) continue;
    const list = [...sources.values()];
    const unresolved = new Set(list);
    for (let n = 1; n <= 6 && unresolved.size; n++) {
      const names = list.map(row => row.folders.slice(-n).join(' › ').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(-1000));
      const counts = new Map<string, number>();
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
      list.forEach((item, i) => {
        if (!unresolved.has(item)) return;
        if (names[i] && counts.get(names[i]) === 1) {
          for (const id of item.ids) result.set(id, names[i]);
          unresolved.delete(item);
        } else if (n === 6) {
          const leaf = names[i].split(' › ').at(-1)!.slice(-990);
          for (const id of item.ids) result.set(id, (leaf + ' #' + (i + 1)).trim());
        }
      });
    }
  }
  return result;
}
