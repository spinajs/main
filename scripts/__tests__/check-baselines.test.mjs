import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countSuppressions, countViolations, grown } from '../check-baselines.mjs';

const suppressed = (entries) => countSuppressions(Object.fromEntries(entries.map(([file, rule, count]) => [file, { [rule]: { count } }])));

test('a new error in a package is reported', () => {
  const before = suppressed([['packages/orm/src/a.ts', 'complexity', 1]]);
  assert.deepEqual(grown(before, suppressed([['packages/orm/src/a.ts', 'complexity', 2]])), ['packages/orm complexity: 1 -> 2']);
  assert.deepEqual(grown(before, suppressed([['packages/orm/src/a.ts', 'max-depth', 1]])), ['packages/orm max-depth: 0 -> 1']);
  assert.deepEqual(grown(before, suppressed([['packages/http/src/a.ts', 'complexity', 1]])), ['packages/http complexity: 0 -> 1']);
});

test('fixing errors or moving a file inside its package is fine', () => {
  const before = suppressed([['packages/orm/src/a.ts', 'complexity', 2]]);
  assert.deepEqual(grown(before, suppressed([['packages/orm/src/b/a.ts', 'complexity', 2]])), []);
  assert.deepEqual(grown(before, suppressed([])), []);
});

test('a new dependency violation is reported', () => {
  const cycle = { from: 'packages/di/src/a.ts', rule: { name: 'no-circular' } };
  assert.deepEqual(grown(countViolations([cycle]), countViolations([cycle, cycle])), ['packages/di no-circular: 1 -> 2']);
  assert.deepEqual(grown(countViolations([cycle]), countViolations([cycle])), []);
});
