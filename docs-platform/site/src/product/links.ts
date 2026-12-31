import { routeOf } from '@docs-platform/model/content-rules';
import { npmOrgUrl, release, repoUrl } from '../navigation/shell.ts';
import { TAB_LABELS } from '../navigation/tabs.ts';

// Only pages that exist: test/build/landing-pages.test.ts looks for each internal link of the page in docs/.
export interface Link {
  label: string;
  href: string;
}

export interface MenuLink extends Link {
  text: string;
}

export const docs: Link = { label: TAB_LABELS.docs, href: '/docs/' };
export const github: Link = { label: 'GitHub', href: repoUrl };
export const getStarted: Link = { label: 'Get started', href: '/getting-started/' };

const packages: Link = { label: TAB_LABELS.packages, href: '/packages/' };
const examples: Link = { label: TAB_LABELS.examples, href: '/examples/' };
const ckit: Link = { label: 'ckit', href: 'https://ckit.dev/' };
const whatsNew: Link[] = release === undefined ? [] : [{ label: TAB_LABELS['whats-new'], href: routeOf(release.whatsNew).url }];

/** The links of the bar. The Product menu stands between the two lists. */
export const barStart: readonly Link[] = [docs, packages, examples];
export const barEnd: readonly Link[] = [ckit, ...whatsNew];

export const productMenu: readonly MenuLink[] = [
  { label: TAB_LABELS.tooling, href: '/tooling/', text: 'CLI, compiler, generators, lint rules and test kits' },
  { label: 'Agent-ready', href: '/ai-agents/', text: 'llms.txt, Markdown pages and a docs server for coding agents' },
];

export const footerColumns: readonly { title: string; links: readonly Link[] }[] = [
  { title: 'Documentation', links: [{ label: 'Getting started', href: getStarted.href }, packages, examples, ...whatsNew] },
  { title: 'Product', links: [...productMenu, ckit] },
  { title: 'Project', links: [github, ...(npmOrgUrl === undefined ? [] : [{ label: 'npm', href: npmOrgUrl }])] },
  { title: 'coderush', links: [{ label: 'coderush.pl', href: 'https://coderush.pl' }] },
];

export const telemetry: Link = { label: 'Telemetry', href: '/usage/' };
