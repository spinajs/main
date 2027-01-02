import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-path-prefix-check.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-path-prefix-check', rule, {
  valid: [
    "const rel = relative(root, path); const inside = rel.split(sep)[0] !== '..' && !isAbsolute(rel);",
    // manifest, tenancy: the separator ends the prefix at a folder
    "const rel = relative(root, path); const leaves = rel === '..' || rel.startsWith(`..${sep}`);",
    'resolve(file).startsWith(root + sep);',
    'const prefix = `${resolve(root)}${sep}`; file.startsWith(prefix);',
    // no paths
    "parts.join('.').startsWith(prefix);",
    "normalize(name).startsWith('@');",
    'url.startsWith(base);',
    'const name = (() => read())(); name.startsWith(prefix);',
  ],
  invalid: [
    { code: 'sourceFiles.filter((f) => resolve(f.fileName).startsWith(rootDir));', errors: [{ messageId: 'prefix' }] },
    { code: "resolvePath(file).startsWith(resolvePath(provider.resolvePath('')));", errors: [{ messageId: 'prefix' }] },
    { code: "const rel = relative(root, file); const inPackage = !rel.startsWith('..') && !isAbsolute(rel);", errors: [{ messageId: 'prefix' }] },
    { code: 'const root = path.join(base, name); file.startsWith(root);', errors: [{ messageId: 'prefix' }] },
  ],
});
