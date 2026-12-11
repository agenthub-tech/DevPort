import test from 'node:test';
import assert from 'node:assert/strict';
import { diffFilesForTask, diffTotals, parseUnifiedDiff } from '../client/diff.mjs';

const patch = `diff --git a/backend/calculator.mjs b/backend/calculator.mjs
index 3597119..3693648 100644
--- a/backend/calculator.mjs
+++ b/backend/calculator.mjs
@@ -1,3 +1,3 @@
 export function add(left, right) {
-  return left - right;
+  return left + right;
 }
diff --git a/frontend/format-total.mjs b/frontend/format-total.mjs
index babc252..a9aa8b6 100644
--- a/frontend/format-total.mjs
+++ b/frontend/format-total.mjs
@@ -1,3 +1,3 @@
 export function formatTotal(cents) {
-  return (cents / 100).toFixed(0);
+  return (cents / 100).toFixed(2);
 }
`;

test('unified diff 解析文件、行号与增删统计', () => {
  const files = parseUnifiedDiff(patch);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map(file => file.path), ['backend/calculator.mjs', 'frontend/format-total.mjs']);
  assert.deepEqual(files.map(file => [file.additions, file.deletions]), [[1, 1], [1, 1]]);
  const changed = files[0].hunks[0].lines.filter(line => line.kind !== 'context');
  assert.deepEqual(changed.map(line => [line.kind, line.oldNumber, line.newNumber]), [
    ['remove', 2, null],
    ['add', null, 2],
  ]);
  assert.deepEqual(diffTotals(files), { additions: 2, deletions: 2 });
});

test('文件修改事件与 turn diff 合并后仍保留完整 hunks', () => {
  const files = diffFilesForTask({
    items: [{
      type: 'fileChange',
      changes: [{
        path: 'backend/calculator.mjs',
        kind: 'update',
        diff: patch.split('diff --git a/frontend')[0],
      }],
    }],
    codex: { turnDiff: patch },
  });
  assert.deepEqual(files.map(file => file.path), ['backend/calculator.mjs', 'frontend/format-total.mjs']);
  assert.deepEqual(files.map(file => [file.additions, file.deletions]), [[1, 1], [1, 1]]);
  assert.equal(files[0].hunks[0].lines.length, 4);
});
