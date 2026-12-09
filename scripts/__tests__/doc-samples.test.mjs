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

test('puts titled samples of a page into one project folder', () => {
  assert.equal(samplePath('/out', 'examples', '00-rest-api-with-the-orm', 0, 'src/index.ts'), join('/out', 'examples', '00-rest-api-with-the-orm', 'src/index.ts'));
  assert.equal(samplePath('/out', 'di', '01-registering-services', 2, undefined), join('/out', 'di', '01-registering-services-3.ts'));
});
