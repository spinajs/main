import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { denial } from '../../.claude/hooks/test-scope-gate.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// packages/http has a `spec` glob in .mocharc.json, packages/create-spinajs has none.
const HTTP = join(ROOT, 'packages/http');

const DENIED = [
  [ROOT, 'npm test'],
  [ROOT, 'npm run test'],
  [ROOT, 'rtk npm test 2>&1 | tail -20'],
  [ROOT, 'node scripts/test-all.mjs --ci --concurrency 4'],
  [ROOT, 'git status && npm run lint'],
  [ROOT, 'npm run lint -- --fix'],
  [ROOT, '(cd packages/http && npm test) & npm run lint'],
  [HTTP, 'cd ../.. && npm test'],
  [HTTP, 'npx mocha test/args.test.ts --bail'],
  [HTTP, 'npx ts-mocha -p tsconfig.json "test/args.test.ts"'],
  [ROOT, 'cd packages/http && OFFLOAD=off npx mocha test/args.test.ts'],
];

const ALLOWED = [
  [ROOT, 'FULL_RUN=1 npm run lint'],
  [ROOT, "$env:FULL_RUN = '1'; npm test"],
  [ROOT, 'npm test -- --only http,di'],
  [ROOT, 'node scripts/test-all.mjs --only http'],
  [ROOT, 'npm test -w @spinajs/http'],
  [ROOT, 'npm run lint -- packages/http'],
  [ROOT, 'npm run test:scripts'],
  [ROOT, 'cd packages/http && npm test'],
  // This package has a scripts/test-all.mjs of its own.
  [ROOT, 'cd packages/email && npm test'],
  [HTTP, 'npm run lint'],
  [HTTP, 'npx mocha --no-config -n loader=ts-node/esm test/args.test.ts'],
  [HTTP, 'npx mocha test/args.test.ts --grep "one name"'],
  [HTTP, 'npx mocha'],
  [HTTP, 'R="--no-config -n loader=ts-node/esm"; npx mocha $R test/args.test.ts'],
  [ROOT, 'for p in http di; do cd packages/$p; npm test; done'],
  [ROOT, 'suite() { cd packages/http; npm test; }'],
  [join(ROOT, 'packages/create-spinajs'), 'npx mocha test/args.test.ts --bail'],
  [ROOT, 'git commit -m "docs: say when\nnpm test\nruns everything"'],
  [ROOT, "cat > notes.md <<'EOF'\nnpm test\nEOF\nls"],
];

for (const [cwd, command] of DENIED) test(`denies: ${command}`, () => assert.match(denial(command, cwd) ?? '', /FULL_RUN=1|--no-config/));
for (const [cwd, command] of ALLOWED) test(`allows: ${command}`, () => assert.equal(denial(command, cwd), undefined));

test('answers a hook call with a denial', () => {
  const hook = join(ROOT, '.claude/hooks/test-scope-gate.mjs');
  const input = JSON.stringify({ cwd: ROOT, tool_name: 'Bash', tool_input: { command: 'npm test' } });
  const { status, stdout } = spawnSync(process.execPath, [hook], { input, encoding: 'utf8' });
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).hookSpecificOutput.permissionDecision, 'deny');
});
