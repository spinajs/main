import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-helper-copies.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const fileIn = (name) => fileURLToPath(new URL(`../../packages/${name}/src/file.ts`, import.meta.url));
const copyOf = (helper, from = '@spinajs/util') => [{ messageId: 'copy', data: { helper, from } }];
const filename = fileIn('http');

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-helper-copies', rule, {
  valid: [
    // neither package depends on @spinajs/util or @spinajs/exceptions
    { code: 'const text = e instanceof Error ? e.message : String(e);', filename: fileIn('client') },
    { code: 'const names = [...new Set(rows)].sort();', filename: fileIn('exceptions') },
    { code: 'const names = [...new Set(rows)].sort();', filename: fileURLToPath(new URL('../../packages/authz/src/migrations/file.ts', import.meta.url)) },
    ...[
      'errorMessage(error);',
      // another fallback than String() gives another text
      'const text = error instanceof Error ? error.message : quote(error);',
      // errorClassOf() gives the class name when `name` is not set, describeError() too
      'const type = error instanceof Error ? error.name : typeof error;',
      // truncate() counts the mark as a part of the length
      'const shown = v.length > 64 ? `${v.slice(0, 64)}...` : v;',
      // errorCode() gives no numbers
      'const code = (e as { code?: unknown }).code;',
      "const isArrayLike = typeof v === 'object' && v !== null && 'length' in v;",
      "const other = typeof a === 'object' && b !== null && !Array.isArray(a);",
      'while (this.windows.size >= this.maxKeys) this.windows.delete(this.windows.keys().next().value);',
      'const ordered = [...new Set(tags)].sort((a, b) => a.length - b.length);',
      "const hash = createHash('sha256').update(a).update(b).digest('hex');",
      "const hash = createHash('sha256').update(text, 'latin1').digest('hex');",
      "const hash = createHash('sha256').update(text).digest('base64');",
      'await new Promise((resolve) => setTimeout(resolve, delay).unref());',
      'for (let i = 0; i < rows.length; i += 1) send(rows[i]);',
    ].map((code) => ({ code, filename })),
  ],
  invalid: [
    ['const text = error instanceof Error ? error.message : String(error);', copyOf('errorMessage', '@spinajs/exceptions')],
    ['throw new Failed(`no: ${(err as Error).message}`);', copyOf('errorMessage', '@spinajs/exceptions')],
    ['const failure = err instanceof Error ? err : new Error(String(err));', copyOf('toError', '@spinajs/exceptions')],
    ["const gone = (err as NodeJS.ErrnoException).code === 'ENOENT';", copyOf('errorCode', '@spinajs/exceptions')],
    ["const ok = typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1;", copyOf('isPlainObject')],
    ["if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail();", copyOf('isPlainObject')],
    ["const ok = Array.isArray(raw) && raw.length > 0 && raw.every((s): s is string => typeof s === 'string');", copyOf('isStringArray')],
    ['const ok = since instanceof Date && !Number.isNaN(since.getTime());', copyOf('isValidDate')],
    ["const name = typeof row.name === 'string' && row.name !== '' ? row.name : undefined;", copyOf('asNonEmptyString')],
    ['const set = Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined));', copyOf('omitUndefined')],
    ['Object.defineProperty(out, key, { value: walk(item), enumerable: true, writable: true, configurable: true });', copyOf('defineOwn')],
    ['entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));', copyOf('compareStrings')],
    ['const names = [...new Set(tagNames)].sort();', copyOf('sortedUnique')],
    ['for (let i = 0; i < rows.length; i += SIZE) await Log.insert(rows.slice(i, i + SIZE));', copyOf('chunk')],
    ['if (this.memo.size > this.max) this.memo.delete(this.memo.keys().next().value!);', copyOf('BoundedMap')],
    [String.raw`const pattern = table.replace(/[.*+?^${'$'}{}()|[\]\\]/g, '\\$&');`, copyOf('escapeRegExp')],
    [String.raw`const token = key.replace(/~/g, '~0').replace(/\//g, '~1');`, copyOf('escapeJsonPointer')],
    ["const key = token.replace(/~1/g, '/').replace(/~0/g, '~');", copyOf('unescapeJsonPointer')],
    ['const hook = `do${name[0].toUpperCase()}${name.slice(1)}`;', copyOf('capitalize')],
    ['await new Promise((resolve) => setTimeout(resolve, 100));', copyOf('sleep')],
    ["const hash = createHash('sha256').update(json, 'utf8').digest('hex');", copyOf('sha256', '@spinajs/util/crypto')],
    ["const id = randomBytes(32).toString('base64url');", copyOf('randomToken', '@spinajs/util/crypto')],
    ["const key = Buffer.from(row.publicKey).toString('base64url');", copyOf('encodeB64url', '@spinajs/util/crypto')],
  ].map(([code, errors]) => ({ code, errors, filename })),
});
