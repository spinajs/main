import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Instrumenter } from '@stryker-mutator/instrumenter';
import { readTargets } from '../mutation/gate.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WHOLE = 'stryker.config.json';
const { targets } = readTargets(fileURLToPath(new URL('../mutation/targets.json', import.meta.url)));
const strykerConfig = (pkg, file) => JSON.parse(readFileSync(join(ROOT, 'packages', pkg, file), 'utf8'));

// Stryker's `<file>:<from>-<to>` form (core's MUTATION_RANGE_REGEX), lines only: a shard of one big file.
const RANGE = /^(src\/[^:!*]+\.ts):(\d+)-(\d+)$/;

// Stryker's reading of `mutate`: patterns apply in order, a `!` pattern removes what earlier ones added.
function mutatedFiles(pkg, patterns) {
  for (const p of patterns) assert.match(p, /^!?src\//, `${pkg}: mutate pattern ${p} must start with src/`);
  const all = readdirSync(join(ROOT, 'packages', pkg, 'src'), { recursive: true }).map((f) => `src/${f.split('\\').join('/')}`);
  const files = new Set();
  for (const p of patterns.filter((q) => !RANGE.test(q))) {
    if (p.startsWith('!')) for (const f of [...files]) matchesGlob(f, p.slice(1)) && files.delete(f);
    else for (const f of all) if (matchesGlob(f, p)) files.add(f);
  }
  return files;
}

function rangesOf(pkg, patterns) {
  return patterns.flatMap((p) => {
    const m = RANGE.exec(p);
    if (!m) return [];
    assert.ok(readdirSync(join(ROOT, 'packages', pkg, 'src'), { recursive: true }).some((f) => `src/${f.split('\\').join('/')}` === m[1]), `${pkg}: ${p} names no file`);
    return [{ file: m[1], from: Number(m[2]), to: Number(m[3]) }];
  });
}

const silent = () => {};
const instrumenter = new Instrumenter({ isTraceEnabled: () => false, isDebugEnabled: () => false, isInfoEnabled: () => false, trace: silent, debug: silent, info: silent, warn: silent, error: silent, fatal: silent });

// Stryker keeps a mutant only when its whole location lies inside a range, so a cut through a statement drops it.
async function mutantCount(content, name, mutate) {
  const result = await instrumenter.instrument([{ name, content, mutate }], { plugins: null, excludedMutations: [], ignorers: [], noHeader: false });
  return result.mutants.length;
}

const sharded = [...new Set(targets.filter((t) => t.config !== WHOLE).map((t) => t.package))];

test('the engine, RBAC and workflow targets are sharded', () => {
  assert.deepEqual(sharded.sort(), ['authz', 'authz-rbac', 'workflow']);
});

// The whole-package stryker.config.json stays for local runs and triage, and is the set the shards must cover.
for (const pkg of sharded) {
  test(`the shards of ${pkg} cover its ${WHOLE} mutate set exactly once`, () => {
    const whole = mutatedFiles(pkg, strykerConfig(pkg, WHOLE).mutate);
    const shards = targets.filter((t) => t.package === pkg).map((t) => {
      const { mutate } = strykerConfig(pkg, t.config);
      return { name: t.name, files: mutatedFiles(pkg, mutate), ranged: new Set(rangesOf(pkg, mutate).map((r) => r.file)) };
    });
    assert.ok(whole.size > 0);
    for (const s of shards) assert.ok(s.files.size + s.ranged.size > 0, `${s.name} mutates no file`);
    for (const [i, a] of shards.entries()) {
      for (const b of shards.slice(i + 1)) {
        assert.deepEqual([...a.files].filter((f) => b.files.has(f) || b.ranged.has(f)), [], `${a.name} and ${b.name} both mutate these`);
        assert.deepEqual([...b.files].filter((f) => a.ranged.has(f)), [], `${a.name} and ${b.name} both mutate these`);
      }
    }
    const union = new Set(shards.flatMap((s) => [...s.files, ...s.ranged]));
    assert.deepEqual([...whole].filter((f) => !union.has(f)), [], `no shard of ${pkg} mutates these`);
    assert.deepEqual([...union].filter((f) => !whole.has(f)), [], `shards of ${pkg} mutate these, ${WHOLE} does not`);
  });

  const ranges = targets.filter((t) => t.package === pkg).flatMap((t) => rangesOf(pkg, strykerConfig(pkg, t.config).mutate));
  if (ranges.length === 0) continue;
  // An edit of a ranged file moves its lines: this fails until the ranges are re-cut (scripts/mutation/README.md, "Shards").
  test(`the line ranges of ${pkg} cover each ranged file from its first line to its last, and lose no mutant`, async () => {
    for (const file of new Set(ranges.map((r) => r.file))) {
      const own = ranges.filter((r) => r.file === file).sort((a, b) => a.from - b.from);
      const content = readFileSync(join(ROOT, 'packages', pkg, file), 'utf8');
      assert.equal(own[0].from, 1, `${pkg}/${file}: the first range starts at line 1`);
      for (const [i, r] of own.entries()) {
        assert.ok(r.from <= r.to, `${pkg}/${file}:${r.from}-${r.to} is empty`);
        if (i > 0) assert.equal(r.from, own[i - 1].to + 1, `${pkg}/${file}: ranges ${own[i - 1].from}-${own[i - 1].to} and ${r.from}-${r.to} leave a gap or overlap`);
      }
      assert.equal(own.at(-1).to, content.split('\n').length, `${pkg}/${file}: the last range ends at the file's last line`);
      let inRanges = 0;
      for (const r of own) inRanges += await mutantCount(content, file, [{ start: { line: r.from - 1, column: 0 }, end: { line: r.to - 1, column: Number.MAX_SAFE_INTEGER } }]);
      assert.equal(inRanges, await mutantCount(content, file, true), `${pkg}/${file}: a range boundary cuts through a mutant, which no shard then tests`);
    }
  });
}

// Two shards of one package run side by side in CI; the workflow uploads <package>/<report> as mutation-<target>/mutation.json.
test('every target config has its own report file named mutation.json and its own temp dir', () => {
  const reports = new Set();
  const temps = new Set();
  for (const t of targets) {
    const config = strykerConfig(t.package, t.config);
    const report = `${t.package}/${config.jsonReporter.fileName}`;
    assert.match(report, /\/mutation\.json$/, `${t.name}: the gate reads mutation.json`);
    assert.ok(!reports.has(report), `${t.name}: report ${report} is shared`);
    assert.ok(!temps.has(config.tempDirName), `${t.name}: tempDirName ${config.tempDirName} is shared`);
    reports.add(report);
    temps.add(config.tempDirName);
  }
});
