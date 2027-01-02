import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

const cwd = fileURLToPath(new URL('../../', import.meta.url));

for (const file of readdirSync(new URL('../lint-rules/', import.meta.url))) {
  const { rule, oldBreaks } = await import(`../lint-rules/${file}`);

  test(`${file}: every file of oldBreaks still breaks the rule; take a repaired one off the list`, async () => {
    const eslint = new ESLint({
      cwd,
      overrideConfigFile: true,
      overrideConfig: { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, linterOptions: { noInlineConfig: true }, plugins: { repo: { rules: { rule } } }, rules: { 'repo/rule': 'error' } },
    });
    const results = await eslint.lintFiles(oldBreaks);

    assert.equal(results.length, oldBreaks.length);
    assert.deepEqual(results.filter(({ messages }) => !messages.some(({ ruleId }) => ruleId === 'repo/rule')).map(({ filePath }) => filePath), []);
  });
}
