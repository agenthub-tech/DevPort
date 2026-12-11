function diffPath(value) {
  const path = String(value || '').split('\t')[0].trim();
  if (!path || path === '/dev/null') return '';
  return path.replace(/^[ab]\//, '');
}

function hunkHeader(line) {
  const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
  if (!match) return null;
  return { header: line, oldNumber: Number(match[1]), newNumber: Number(match[2]), lines: [] };
}

function finishFile(files, file) {
  if (!file) return;
  const path = file.path || file.oldPath;
  if (!path) return;
  files.push({
    path,
    oldPath: file.oldPath || path,
    kind: file.kind || 'update',
    hunks: file.hunks,
  });
}

export function parseUnifiedDiff(input) {
  const files = [];
  let file;
  let hunk;
  let oldNumber = 0;
  let newNumber = 0;
  const finishHunk = () => {
    hunk = null;
  };
  const ensureFile = (path = '') => {
    if (!file) file = { path, oldPath: path, kind: 'update', hunks: [] };
    return file;
  };
  for (const line of String(input || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      finishHunk();
      finishFile(files, file);
      const match = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      file = { path: diffPath(match?.[2]), oldPath: diffPath(match?.[1]), kind: 'update', hunks: [] };
      continue;
    }
    if (line.startsWith('--- ')) {
      finishHunk();
      const path = diffPath(line.slice(4));
      if (file && file.hunks.length) {
        finishFile(files, file);
        file = { path: '', oldPath: '', kind: 'update', hunks: [] };
      }
      const current = ensureFile(path);
      current.oldPath = path;
      if (!path) current.kind = 'add';
      continue;
    }
    if (line.startsWith('+++ ')) {
      finishHunk();
      const current = ensureFile();
      const path = diffPath(line.slice(4));
      current.path = path || current.path;
      if (!current.oldPath) current.kind = 'add';
      if (!path) current.kind = 'delete';
      continue;
    }
    if (/^(?:index |new file mode |deleted file mode |similarity index |rename from |rename to |Binary files |GIT binary patch)/.test(line)) {
      const current = ensureFile();
      if (line.startsWith('new file mode')) current.kind = 'add';
      if (line.startsWith('deleted file mode')) current.kind = 'delete';
      if (line.startsWith('rename from ')) current.oldPath = diffPath(line.slice(12));
      if (line.startsWith('rename to ')) current.path = diffPath(line.slice(10));
      continue;
    }
    if (line.startsWith('@@')) {
      const next = hunkHeader(line);
      if (!next) continue;
      const current = ensureFile();
      hunk = next;
      oldNumber = next.oldNumber;
      newNumber = next.newNumber;
      current.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('\\ No newline')) {
      hunk.lines.push({ kind: 'meta', oldNumber: null, newNumber: null, text: line });
    } else if (line.startsWith('+')) {
      hunk.lines.push({ kind: 'add', oldNumber: null, newNumber, text: line.slice(1) });
      newNumber += 1;
    } else if (line.startsWith('-')) {
      hunk.lines.push({ kind: 'remove', oldNumber, newNumber: null, text: line.slice(1) });
      oldNumber += 1;
    } else if (line.startsWith(' ')) {
      hunk.lines.push({ kind: 'context', oldNumber, newNumber, text: line.slice(1) });
      oldNumber += 1;
      newNumber += 1;
    }
  }
  finishFile(files, file);
  const seen = new Map();
  for (const entry of files) {
    if (!seen.has(entry.path)) seen.set(entry.path, { ...entry, hunks: [], additions: 0, deletions: 0 });
    const target = seen.get(entry.path);
    for (const current of entry.hunks) {
      target.hunks.push(current);
      for (const line of current.lines) {
        if (line.kind === 'add') target.additions += 1;
        if (line.kind === 'remove') target.deletions += 1;
      }
    }
  }
  return [...seen.values()];
}

export function diffFilesForTask(task) {
  const files = new Map();
  const add = (entry, raw = '') => {
    const existing = files.get(entry.path);
    if (!existing) {
      files.set(entry.path, { ...entry, raw, additions: entry.additions || 0, deletions: entry.deletions || 0 });
      return;
    }
    if (!existing.hunks.length && entry.hunks.length) {
      existing.hunks = entry.hunks;
      existing.raw = raw;
    }
    existing.additions = Math.max(existing.additions, entry.additions || 0);
    existing.deletions = Math.max(existing.deletions, entry.deletions || 0);
    existing.oldPath = entry.oldPath || existing.oldPath;
    existing.kind = entry.kind !== 'update' ? entry.kind : existing.kind;
  };
  for (const entry of parseUnifiedDiff(task?.codex?.turnDiff)) add(entry, task?.codex?.turnDiff || '');
  for (const item of task?.items || []) {
    if (item.type !== 'fileChange') continue;
    for (const change of item.changes || []) {
      if (!change?.path) continue;
      const parsed = parseUnifiedDiff(change.diff);
      const source = parsed.find(entry => entry.path === change.path)
        || parsed.find(entry => entry.oldPath === change.path)
        || parsed[0];
      const entry = source || { path: change.path, oldPath: change.path, kind: change.kind || 'update', hunks: [], additions: 0, deletions: 0 };
      add({
        ...entry,
        path: change.path,
        oldPath: change.movePath || change.path,
        kind: change.kind || entry.kind,
      }, change.diff || '');
    }
  }
  return [...files.values()].sort((left, right) => left.path.localeCompare(right.path, 'zh-CN'));
}

export function diffTotals(files) {
  return files.reduce((total, file) => ({
    additions: total.additions + (file.additions || 0),
    deletions: total.deletions + (file.deletions || 0),
  }), { additions: 0, deletions: 0 });
}
