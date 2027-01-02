import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd, ruleFilter: ({ ruleId }) => ruleId === 'no-console' });

test('a command that prints with console instead of its logger fails the lint', async () => {
  const filePath = 'packages/authn-keys/src/cli/AddKey.ts';
  const code = readFileSync(new URL(`../../${filePath}`, import.meta.url), 'utf8');
  const [clean] = await eslint.lintText(code, { filePath });
  const [broken] = await eslint.lintText(code.replace('this.Log.success(', 'console.log('), { filePath });

  assert.equal(clean.errorCount, 0);
  assert.deepEqual(broken.messages.map(({ ruleId, severity }) => [ruleId, severity]), [['no-console', 2]]);
});

test('the packages without a logger may use console', async () => {
  const { rules } = await eslint.calculateConfigForFile('packages/di/src/container.ts');

  assert.equal(rules['no-console'], undefined);
});
