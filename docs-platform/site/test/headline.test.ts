import { expect, it } from 'vitest';
import { splitHeadline, twoTone } from '../src/content/headline.ts';

it('cuts off a first paragraph that is bold and nothing else', () => {
  expect(splitHeadline('\n<p><strong>One. Two.</strong></p>\n<p>Lead.</p>')).toEqual({ headline: 'One. Two.', rest: '\n<p>Lead.</p>' });
  for (const html of ['<p><strong>Limit.</strong> Text.</p>', '<p>Text.</p><p><strong>One.</strong></p>', '']) expect(splitHeadline(html)).toEqual({ headline: undefined, rest: html });
});

it.each([
  ['Everything it does. Find it, read it. Run it.', { title: 'Everything it does.', soft: 'Find it, read it. Run it.' }],
  ['SpinaJS 4.0. A build step.', { title: 'SpinaJS 4.0.', soft: 'A build step.' }],
  ['Three ways in.', { title: 'Three ways in.' }],
])('gives the first sentence of "%s" the strong tone', (text, headline) => {
  expect(twoTone(text)).toEqual(headline);
});
