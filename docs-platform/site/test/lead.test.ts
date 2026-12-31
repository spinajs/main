import { expect, it } from 'vitest';
import { splitLead } from '../src/content/lead.ts';

it('cuts off the first paragraph', () => {
  expect(splitLead('\n<p>Reads <code>a</code>\nand b.</p>\n<h2>H</h2><p>c</p>')).toEqual({ lead: '\n<p>Reads <code>a</code>\nand b.</p>', rest: '\n<h2>H</h2><p>c</p>' });
});

it.each(['<h2>H</h2><p>Text.</p>', '<p>Its default export is:</p><pre></pre><p>Text.</p>'])('finds no lead in %s', (html) => {
  expect(splitLead(html)).toEqual({ lead: '', rest: html });
});
