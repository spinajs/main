import { expect } from 'chai';
import 'mocha';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { defineAssertions, formatResults, verifyAssertions } from '../src/index.js';
import { invoicesIR } from './fixtures/invoices.js';

const page = fileURLToPath(new URL('../../../docs/authz-verify/03-cli.md', import.meta.url));

/** The fenced `text` block right after the `## Example output` heading. */
function exampleOutput(markdown: string): string[] {
  // A Windows checkout may hold the page with CRLF line ends.
  const text = markdown.replace(/\r\n/g, '\n');
  const at = text.indexOf('## Example output');
  if (at < 0) throw new Error('03-cli.md has no "## Example output" section');
  const block = /```text\n([\s\S]*?)\n```/.exec(text.slice(at));
  if (block === null) throw new Error('no text block after "## Example output"');
  return block[1].split('\n');
}

describe('docs/authz-verify examples', () => {
  it('03-cli.md shows what authz:verify prints for the documented assertions', async () => {
    const set = defineAssertions(({ implies, never, onlyVia }) => [implies('invoice:approve', 'invoice:read'), onlyVia('invoice:approve', ['role:accountant@org']), never({ holder: 'public', permission: '*:update' })]);
    const results = await verifyAssertions(invoicesIR(), set, { solver: async () => undefined });
    expect(formatResults(results, 'text')).to.deep.equal(exampleOutput(readFileSync(page, 'utf8')));
  });
});
