import type { ArraySectionName, ObjectSection, ObjectSectionName, PluginOptionalKeys, SectionName, SectionRef } from './contract.js';

/** Every section a plugin may fill, in the order a fragment writes them. */
export const SECTIONS: { readonly [S in ArraySectionName]: 'list' } & { readonly [S in ObjectSectionName]: 'object' } = {
  services: 'list',
  values: 'list',
  controllers: 'list',
  controllerBases: 'list',
  classProperties: 'list',
  socketControllers: 'list',
  socketControllerBases: 'list',
  socketContracts: 'list',
  configModules: 'list',
  configUsages: 'list',
  models: 'list',
  migrations: 'list',
  schedules: 'list',
  commands: 'list',
  queueMessages: 'list',
  workflows: 'list',
  sqlQueries: 'list',
  sqlDialects: 'list',
  cacheModels: 'list',
  personalData: 'list',
  aiTools: 'list',
  authz: 'object',
  tenancy: 'object',
};

// Function-typed members, not methods: callers take them off the rule (`const { empty, present } = OBJECT_SECTIONS.authz`).
export interface ObjectSectionRule<S extends ObjectSectionName> {
  /** Every required key with its empty value, in the key order fragments have. A key no plugin wrote keeps this value. */
  empty: () => ObjectSection<S>;
  /** Whether the completed section is written at all. */
  present: (section: ObjectSection<S>) => boolean;
  /** The optional keys plugins may write, in fragment order after the required keys; each is left out while it is an empty list. */
  optional: readonly PluginOptionalKeys[S][];
}

/** The facts about an object section that span its writers: key order, the value of an unwritten key, and when the section exists. */
export const OBJECT_SECTIONS: { readonly [S in ObjectSectionName]: ObjectSectionRule<S> } = {
  authz: {
    empty: () => ({ resources: [], permissions: [], entryPoints: [], findings: [], ignores: [], flow: { entryPoints: 0, unresolvedRoots: 0, opaqueCalls: 0, externalCalls: 0, foreignModelQueries: 0 } }),
    present: (section) => section.resources.length > 0 || section.entryPoints.length > 0 || section.ignores.length > 0,
    optional: [],
  },
  tenancy: {
    empty: () => ({ models: [], entryPoints: [], escapes: [], ignores: [] }),
    present: (section) => section.models.length > 0 || section.entryPoints.some((entry) => entry.declared !== undefined) || section.escapes.length > 0 || section.ignores.length > 0,
    optional: ['reaches'],
  },
};

export const isSectionName = (value: string): value is SectionName => Object.hasOwn(SECTIONS, value);

export const isArraySectionName = (value: string): value is ArraySectionName => isSectionName(value) && SECTIONS[value] === 'list';

export const isObjectSectionName = (value: string): value is ObjectSectionName => isSectionName(value) && SECTIONS[value] === 'object';

export function isSectionRef(value: string): value is SectionRef {
  if (isSectionName(value)) return true;
  const dot = value.indexOf('.');
  const section = dot < 0 ? '' : value.slice(0, dot);
  if (!isObjectSectionName(section)) return false;
  const key = value.slice(dot + 1);
  const optional: readonly string[] = OBJECT_SECTIONS[section].optional;
  return Object.hasOwn(OBJECT_SECTIONS[section].empty(), key) || optional.includes(key);
}

export function sectionOf(path: SectionRef): SectionName {
  const dot = path.indexOf('.');
  const name = dot < 0 ? path : path.slice(0, dot);
  if (!isSectionName(name)) throw new Error(`'${path}' is not a manifest section or a key of one`);
  return name;
}

export function refsOverlap(a: SectionRef, b: SectionRef): boolean {
  return a === b || (sectionOf(a) === sectionOf(b) && (a === sectionOf(a) || b === sectionOf(b)));
}
