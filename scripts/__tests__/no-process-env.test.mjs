import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd, ruleFilter: ({ ruleId }) => ruleId === 'no-restricted-properties' });
const severityOf = async (filePath) => {
  const [{ messages }] = await eslint.lintText('export const pool = process.env.UV_THREADPOOL_SIZE;', { filePath });
  return messages.map(({ severity }) => severity);
};

test('a service reads an environment variable through the configuration', async () => {
  assert.deepEqual(await severityOf('packages/authn-local/src/hasher.ts'), [2]);
});

test('a config file may read the environment', async () => {
  assert.deepEqual(await severityOf('packages/authn-local/src/config/authn-local.ts'), []);
});
