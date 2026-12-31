import { describe, expect, it } from 'vitest';
import { parseIndexPage, validateStartGroups } from '../src/index-page.ts';

const readme = `# Docs

Lead with \`code\`.

Second paragraph.

## Start here

| Page | What it covers |
| --- | --- |
| [Tour](tour.md) | Run \`npm\` first |
| No link | Text |

### Getting started

Create an app.

- [Create](start.md#create)
- [Examples](examples/README.md)
- [Elsewhere](https://x.dev/)

## Guides

| Page | What it covers |
| --- | --- |
| [Deploying](manifest/deploying.md) | Steps |

## Core

| Package | What it covers | Kind |
| --- | --- | --- |
| [\`di\`](di/README.md) | DI | Core |

### Not a start group
`;

describe('parseIndexPage', () => {
  it('reads the headlines of the page and of Start here, which are no lead', () => {
    const { headline, startHeadline, lead } = parseIndexPage('# Docs\n\n**All of it. Find it.**\n\nLead.\n\n## Start here\n\n**Three ways in.**\n\n## Core\n\n**Not shown.**\n');
    expect({ headline, startHeadline, lead }).toEqual({ headline: 'All of it. Find it.', startHeadline: 'Three ways in.', lead: [{ text: 'Lead.', code: false }] });
  });

  it('reads the lead, the groups under Start here and the page tables with the URLs of the site', () => {
    expect(parseIndexPage(readme)).toEqual({
      lead: [
        { text: 'Lead with ', code: false },
        { text: 'code', code: true },
        { text: '.', code: false },
      ],
      groups: [
        {
          title: 'Getting started',
          text: [{ text: 'Create an app.', code: false }],
          links: [
            { title: 'Create', href: '/start/#create' },
            { title: 'Examples', href: '/examples/' },
          ],
          line: 14,
        },
      ],
      pages: [
        {
          section: 'Start here',
          title: 'Tour',
          href: '/tour/',
          text: [
            { text: 'Run ', code: false },
            { text: 'npm', code: true },
            { text: ' first', code: false },
          ],
        },
        { section: 'Guides', title: 'Deploying', href: '/manifest/deploying/', text: [{ text: 'Steps', code: false }] },
      ],
    });
  });
});

describe('validateStartGroups', () => {
  it('reports a group without a text or without a link to a page', () => {
    expect(validateStartGroups(readme)).toEqual([]);
    const message = 'needs a paragraph and a list of links to pages in docs/';
    expect(validateStartGroups('## Start here\n\n### A\n\n- [Create](start.md)\n\n### B\n\nText.\n\n- [Elsewhere](https://x.dev/)\n')).toEqual([
      { line: 3, rule: 'start-group', message: `"A" ${message}` },
      { line: 7, rule: 'start-group', message: `"B" ${message}` },
    ]);
  });
});
