import type { PackageFacts, PackageRef } from '@docs-platform/model/package-facts';
import { splitSections } from './sections.ts';

/** Cuts the HTML of a package README where the facts go: after `## Install`, or above the first section of a page without it. */
export function splitAtFacts(html: string): { before: string; after: string } {
  const { intro, sections } = splitSections(html);
  const end = sections.findIndex((section) => section.includes('<h2 id="install"')) + 1;
  return { before: intro + sections.slice(0, end).join(''), after: sections.slice(end).join('') };
}

export interface RefSection {
  id: string;
  label: string;
  refs: PackageRef[];
  /** The rest is behind "N more". */
  visible: number;
}

/** The computed sections at the end of a package page. The ids differ from what a "Used by" heading in the README gets. */
export function refSections({ dependsOn, usedBy }: PackageFacts): RefSection[] {
  return [
    { id: 'package-depends-on', label: 'Depends on', refs: dependsOn, visible: Infinity },
    { id: 'package-used-by', label: 'Used by', refs: usedBy, visible: 12 },
  ].filter(({ refs }) => refs.length > 0);
}
