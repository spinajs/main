import type { ManifestFragment, RuntimeTypeRef, SourceRef, TypeRef } from '@spinajs/manifest';
import type { DoctorRule } from './doctor.js';
import type { JsonSchema, TypeHandler } from './schema.js';
import type { ts } from './ts.js';

/** Sections a plugin fills: every fragment section except what the engine owns. */
export type PluginSections = Omit<ManifestFragment, 'manifestVersion' | 'package' | 'diagnostics' | 'schemas' | 'scanFiles'>;
export type SectionName = keyof PluginSections;

/** Sections that are a list of entries. */
export type ArraySectionName = { [S in SectionName]-?: NonNullable<PluginSections[S]> extends readonly unknown[] ? S : never }[SectionName];
/** Sections that are one object whose keys several plugins may fill: `authz`, `tenancy`. */
export type ObjectSectionName = Exclude<SectionName, ArraySectionName>;

/** The entry type of a list section. */
export type EntryOf<S extends ArraySectionName> = NonNullable<PluginSections[S]>[number];

/** The keys of `T` that are not optional. */
export type RequiredKeys<T> = { [K in keyof T]-?: Partial<Pick<T, K>> extends Pick<T, K> ? never : K }[keyof T];

/** Optional keys of an object section that plugins write, left out while empty. Every other optional key (`authz.ir`) belongs to the build command. */
export interface PluginOptionalKeys {
  authz: never;
  tenancy: 'reaches';
}

type SectionType<S extends ObjectSectionName> = NonNullable<PluginSections[S]>;

/** An object section as plugins fill it: the required keys of its manifest type and its `PluginOptionalKeys`. */
// Extract: for a generic S the checker cannot prove `PluginOptionalKeys[S]` is a key of the section (`reaches` is not a key of AuthzSection).
export type ObjectSection<S extends ObjectSectionName> = Pick<SectionType<S>, Extract<RequiredKeys<SectionType<S>> | PluginOptionalKeys[S], keyof SectionType<S>>>;

/** One key of an object section: `authz.entryPoints`. */
export type SectionKey = { [S in ObjectSectionName]: `${S}.${Extract<keyof ObjectSection<S>, string>}` }[ObjectSectionName];
/** What `writes` and `reads` name: a section, or one key of an object section. */
export type SectionRef = SectionName | SectionKey;

export type ListSections = { [S in ArraySectionName]?: Array<EntryOf<S>> };
export type KeyedSections = { [S in ObjectSectionName]?: Partial<ObjectSection<S>> };
/** What `analyze` returns and `ctx.sections` shows: lists whole, object sections by key. */
export type PluginOutput = ListSections & KeyedSections;

/** Package names and scope globs, as `package.json#spinajs.compilerPlugins` holds them. */
export interface PackageList {
  readonly patterns: readonly string[];
  matches(packageName: string): boolean;
}

export interface MarkedType {
  readonly value: string;
  readonly declaration: ts.Declaration;
  /** The type arguments the asked type gives the carrier, mapped through the base chain. */
  readonly typeArguments: readonly ts.Type[];
}

/** Reads `@spinajs <role> [value]` markers, and only in packages the plugin list matches. */
export interface MarkerReader {
  readonly checker: ts.TypeChecker;
  declaration(declaration: ts.Node | undefined, role: string): string | undefined;
  /** Follows an import alias; a class merged with an interface may carry the marker on either declaration. */
  symbol(symbol: ts.Symbol | undefined, role: string): string | undefined;
  /** The marker of `type` or of the first of its bases that carries one. A caller splits a union or intersection first. */
  markedType(type: ts.Type, role: string): MarkedType | undefined;
  type(type: ts.Type, role: string): string | undefined;
}

export interface PluginContext {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly packageName: string;
  readonly packageRoot: string;
  /** The analysed package's own source files, sorted by file name. */
  readonly sourceFiles: readonly ts.SourceFile[];
  /**
   * What this plugin declared in `reads`, and the list sections it amends. A list is sorted by source and already filtered
   * by the package's declared dirs; it carries no `mountedBy` or `exported`; entries still have the fields their writer
   * removes in `publish`. A plugin that amends a list sees it before any amender ran, any other reader after all of them.
   * Of an object section the keys written before this plugin ran are there: read only the keys you declared.
   */
  readonly sections: Readonly<PluginOutput>;
  readonly markers: MarkerReader;
  /** The validated manifest fragment a dependency ships (`spinajs.manifest`), or `undefined`. */
  dependencyFragment(packageName: string): ManifestFragment | undefined;
  sourceRef(node: ts.Node): SourceRef;
  /** The outermost node of this package that starts at `source` and satisfies `guard`: the declaration an entry was read from. */
  nodeAt<N extends ts.Node>(source: SourceRef, guard: (node: ts.Node) => node is N): N | undefined;
  typeRef(type: ts.Type, node: ts.Node, nameHint?: string): TypeRef;
  /** Type text only, no schema derivation. */
  plainTypeRef(type: ts.Type): TypeRef;
  runtimeRef(type: ts.Type, node: ts.Node): RuntimeTypeRef | undefined;
  /** `runtimeRef`, or the reason there is none, as the fields of a `TypeRef`. */
  runtimeTypeFields(type: ts.Type, node: ts.Node): Pick<TypeRef, 'ref' | 'refProblem'>;
  /** Publishes a schema the plugin read from source (an explicit `@Schema`, a configuration schema) under `id`. */
  publishSchema(id: string, schema: JsonSchema): void;
  /** A schema of this compile by `$id`: derived from a type, or published. */
  schema(id: string): JsonSchema | undefined;
  /** Runs `compute` once per plugin and compile; `analyze`, `amend` and `publish` get the same value. */
  once<T>(compute: (ctx: PluginContext) => T): T;
  info(code: string, message: string, node?: ts.Node): void;
  warn(code: string, message: string, node?: ts.Node): void;
  error(code: string, message: string, node?: ts.Node): void;
}

/** A type of the plugin's package that only wraps a payload: the schema and the type text are the payload's. */
export interface TransparentWrapper {
  readonly name: string;
  /** Absent for a wrapper that carries no payload type. */
  readonly payload?: ts.Type;
}

export interface SchemaHooks {
  /** Members of the package's base classes that are plumbing, not payload. */
  excludeMember?(declaration: ts.Declaration, checker: ts.TypeChecker): boolean;
  /** Types of the package with their own schema rules. A handler answers only for its own types. */
  readonly handlers?: readonly TypeHandler[];
  wrapper?(type: ts.Type, checker: ts.TypeChecker): TransparentWrapper | undefined;
}

export type EntryHooks<C extends PluginContext = PluginContext> = { readonly [S in ArraySectionName]?: (entry: EntryOf<S>, ctx: C) => EntryOf<S> };

export interface CompilerPlugin {
  /** The package that ships the plugin: its `package.json` name. */
  readonly name: string;
  /** What `analyze` returns. Returning anything else is `PLG007`. */
  readonly writes?: readonly SectionRef[];
  /** What `ctx.sections` shows. The plugin runs after every plugin that writes one of these. */
  readonly reads?: readonly SectionRef[];
  /** A plugin that only reports returns nothing and calls `ctx.warn`. */
  analyze?(ctx: PluginContext): PluginOutput | void;
  /** Adds this package's fields to the entries of a list another plugin wrote; returns the entry to keep. */
  readonly amend?: EntryHooks;
  /** Removes the fields of this plugin's entries that only readers need, before the fragment is written. */
  readonly publish?: EntryHooks;
  readonly doctorRules?: readonly DoctorRule[];
  readonly schema?: SchemaHooks;
}

/** One loaded copy of this package. */
export interface CompilerApiStamp {
  readonly version: string;
  readonly file: string;
  readonly typescript: string;
}

export interface DefinedCompilerPlugin extends CompilerPlugin {
  readonly api: CompilerApiStamp;
}
