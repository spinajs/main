import type { DocFileInfo } from '@docs-platform/model/content-rules';
import type { IndexGroup } from '@docs-platform/model/index-groups';

export interface LlmsCustomSet {
  label: string;
  paths: string[];
  description?: string;
}

/** starlight-llms-txt matches these against entry ids with micromatch: package overviews have no slash in their id. */
export const LLMS_SMALL_EXCLUDE = ['*/*', '*/*/**'];

export const LLMS_DETAILS = [
  '- One file per package: `/_llms-txt/<package>.txt`, listed below.',
  '- Raw Markdown of any page: its path with `.md`, e.g. `/di/01-registering-services.md`; a package overview is `/<package>/README.md`, the docs home `/README.md`.',
  '- `llms-small.txt` holds the package overviews only; `llms-full.txt` holds every page.',
].join('\n');

export function packageSets(pages: readonly DocFileInfo[], groups: readonly IndexGroup[]): LlmsCustomSet[] {
  const descriptions = new Map<string, string>();
  for (const member of groups.flatMap((group) => group.members)) {
    if (member.kind !== 'package') continue;
    const description = [member.packageKind, member.description].filter((part) => part !== undefined).join('. ');
    if (description !== '') descriptions.set(member.name, description);
  }
  const ids = new Map<string, string[]>();
  for (const page of pages) ids.set(page.package, [...(ids.get(page.package) ?? []), page.id]);
  return [...ids]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, paths]) => {
      const description = descriptions.get(label);
      return { label, paths: paths.sort(), ...(description === undefined ? {} : { description }) };
    });
}
