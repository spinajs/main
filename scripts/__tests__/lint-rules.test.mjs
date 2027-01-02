import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

const cwd = fileURLToPath(new URL('../../', import.meta.url));

for (const file of readdirSync(new URL('../lint-rules/', import.meta.url))) {
  const { rule, oldBreaks = {} } = await import(`../lint-rules/${file}`);
  const paths = Object.keys(oldBreaks);
  if (paths.length === 0) continue;

  // `npm run lint` only warns in these files, so this is what stops a new break in one of them.
  test(`${file}: no file of oldBreaks breaks the rule more often than before; take a repaired one off the list`, async () => {
    const eslint = new ESLint({
      cwd,
      overrideConfigFile: true,
      overrideConfig: { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, linterOptions: { noInlineConfig: true }, plugins: { repo: { rules: { rule } } }, rules: { 'repo/rule': 'error' } },
    });
    const results = await eslint.lintFiles(paths);
    const counts = results.map(({ filePath, messages }) => ({ path: relative(cwd, filePath).replaceAll('\\', '/'), breaks: messages.filter(({ ruleId }) => ruleId === 'repo/rule').length }));

    assert.equal(counts.length, paths.length);
    assert.deepEqual(counts.filter(({ path, breaks }) => breaks > oldBreaks[path]), [], 'new breaks');
    assert.deepEqual(counts.filter(({ breaks }) => breaks === 0), [], 'repaired');
  });
}
