import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { extractSamples, samplePath } from '../doc-samples/extract.mjs';

const fence = (info, body) => `\`\`\`${info}\n${body}\n\`\`\`\n`;

test('reads the title of a sample and skips other fences', () => {
  const source = `# Page\n\n${fence('ts sample title="src/models/invoice.ts"', 'export class Invoice {}')}\n${fence('ts', 'partial()')}\n${fence('ts sample', 'export {};')}`;
  assert.deepEqual(extractSamples(source), [
    { line: 4, body: 'export class Invoice {}', title: 'src/models/invoice.ts' },
    { line: 12, body: 'export {};' },
  ]);
});

test('accepts single-quoted titles', () => {
  assert.equal(extractSamples(fence("ts sample title='src/a.ts'", 'export {};'))[0].title, 'src/a.ts');
});

test('rejects an unsafe or a repeated title with its line', () => {
  assert.throws(() => extractSamples(fence('ts sample title="../a.ts"', 'export {};')), /^Error: 1: title "\.\.\/a\.ts" must be a relative path inside the project$/);
  assert.throws(() => extractSamples(fence('ts sample title="a.ts"', 'export {};') + fence('ts sample title="a.ts"', 'export {};')), /^Error: 4: title "a\.ts" repeats on this page$/);
});

test('rejects a title that is not a plain relative path', () => {
  for (const title of ['/a.ts', 'C:/a.ts', 'a\\b.ts', '..\\a.ts', 'a//b.ts', './a.ts', 'a/../b.ts']) {
    assert.throws(() => extractSamples(fence(`ts sample title="${title}"`, 'export {};')), { message: `1: title "${title}" must be a relative path inside the project` }, title);
  }
});

test('rejects a title the compiler would not check', () => {
  assert.throws(() => extractSamples(fence('ts sample title="src/a.json"', '{}')), { message: '1: title "src/a.json" must name a .ts file' });
  assert.throws(() => extractSamples(fence('ts sample title="src/d.mts"', 'export {};')), { message: '1: title "src/d.mts" must name a .ts file' });
  assert.throws(() => extractSamples(fence('ts sample title="src/a.d.ts"', 'export {};')), { message: '1: title "src/a.d.ts" must name a .ts file' });
  assert.throws(() => extractSamples(fence('ts sample title="node_modules/x.ts"', 'export {};')), { message: '1: title "node_modules/x.ts" must not be inside node_modules' });
  assert.throws(() => extractSamples(fence('ts sample title="src/my file.ts"', 'export {};')), { message: '1: title "src/my file.ts" must not contain whitespace' });
});

test('reads the title anywhere in the meta, as the site does', () => {
  assert.deepEqual(extractSamples(fence('ts title="src/j.ts" sample', 'export {};')), [{ line: 2, body: 'export {};', title: 'src/j.ts' }]);
});

test('refuses sample meta it does not understand instead of skipping the block', () => {
  assert.throws(() => extractSamples(fence('ts sample title="src/b.ts" {1}', 'export {};')), { message: '1: unknown option "{1}" on a ts sample fence' });
  assert.throws(() => extractSamples(fence('ts sample title=src/c.ts', 'export {};')), { message: '1: title must be quoted: title=src/c.ts' });
  assert.throws(() => extractSamples(fence('ts sample title=""', 'export {};')), { message: '1: title is empty' });
});

test('dedents a sample indented under a list item', () => {
  const source = '1. Step\n\n   ```ts sample\n   const a = 1;\n     const b = 2;\n   ```\n';
  assert.deepEqual(extractSamples(source), [{ line: 4, body: 'const a = 1;\n  const b = 2;' }]);
});

test('a fence inside a list item closes only at its own indent', () => {
  const source = '1. Step\n\n   ```ts sample\n   const md = `\n```\n`;\n   ```\n';
  assert.deepEqual(extractSamples(source), [{ line: 4, body: 'const md = `\n```\n`;' }]);
});

test('only ts fences are samples', () => {
  assert.deepEqual(extractSamples(fence('js sample', 'x') + fence('tsx sample', 'x') + fence('sh sample', 'x')), []);
});

test('puts titled samples of a page into one project folder', () => {
  assert.equal(samplePath('/out', 'examples', '00-rest-api-with-the-orm', 0, 'src/index.ts'), join('/out', 'examples', '00-rest-api-with-the-orm', 'src/index.ts'));
  assert.equal(samplePath('/out', 'di', '01-registering-services', 2, undefined), join('/out', 'di', '01-registering-services-3.ts'));
});
