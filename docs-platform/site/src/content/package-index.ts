import { PACKAGE_KINDS, type IndexGroup, type IndexMember, type PackageKind } from '@docs-platform/model/index-groups';
import { slug } from 'github-slugger';

type ListedPackage = Extract<IndexMember, { kind: 'package' }> & { packageKind: PackageKind };

/** In the plural, for the filter. */
export const KIND_LABELS: Readonly<Record<PackageKind, string>> = { Core: 'Core', Driver: 'Drivers', Integration: 'Integrations', Tooling: 'Tooling', Contracts: 'Contracts', Example: 'Examples' };

export interface PackageArea {
  /** The anchor GitHub gives the heading of the area in docs/README.md. */
  id: string;
  label: string;
  description: string | undefined;
  packages: ListedPackage[];
}

/** The sections of docs/README.md that list packages. Folders such as `examples/` have no kind, so they are left out. */
export function packageAreas(groups: readonly IndexGroup[]): PackageArea[] {
  return groups
    .map(({ label, description, members }) => ({ id: slug(label), label, description, packages: members.filter(isListedPackage) }))
    .filter(({ packages }) => packages.length > 0);
}

export function countPackages(areas: readonly PackageArea[]): number {
  return areas.reduce((sum, { packages }) => sum + packages.length, 0);
}

/** The tools go last: an app needs the framework first. */
export function toolsLast(areas: readonly PackageArea[]): PackageArea[] {
  const isTools = ({ packages }: PackageArea): boolean => packages[0]?.packageKind === 'Tooling';
  return [...areas.filter((area) => !isTools(area)), ...areas.filter(isTools)];
}

/** The kinds that at least one package has, in the order of PACKAGE_KINDS. */
export function kindCounts(areas: readonly PackageArea[]): { kind: PackageKind; count: number }[] {
  const kinds = areas.flatMap(({ packages }) => packages.map(({ packageKind }) => packageKind));
  return PACKAGE_KINDS.map((kind) => ({ kind, count: kinds.filter((other) => other === kind).length })).filter(({ count }) => count > 0);
}

function isListedPackage(member: IndexMember): member is ListedPackage {
  return member.kind === 'package' && member.packageKind !== undefined;
}
