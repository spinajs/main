import { DEFAULT_COMPILER_PLUGINS, createMarkerReader, packageList, readFragment, ts, type PackageList, type PluginContext, type PluginOutput, type SchemaHooks } from '@spinajs/compiler-api';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Diagnostic, ManifestFragment, SourceRef, TypeRef } from '@spinajs/manifest';
import type { DecoratorInfo } from './decorators.js';
import { isAbstractClass } from './extractors/abstract.js';
import { closurePackageJson } from './fragments.js';
import type { LoadedProgram } from './program.js';
import { runtimeRefOf, type RuntimeTypeFields } from './runtime-ref.js';
import { deriveSchema, type DeriveOptions, type JsonSchema } from './schema/derive.js';
import { baseClassOf, classNamedInChain, declaringPackage, extendsFrameworkClass, isQueueFrameworkMember } from './schema/framework-members.js';
import { sanitizeName } from './schema/naming.js';
import { unwrapTransparent, wrapperName } from './schema/wrappers.js';
import { compareStrings } from '@spinajs/util';

/** The engine's context: what a plugin gets, and what the extractors that still live in the engine also use. */
export interface ExtractorContext extends PluginContext {
  typeRef(type: ts.Type, node: ts.Node, nameHint?: string, derive?: Pick<DeriveOptions, 'excludeMembersOf'>): TypeRef;
  diagnostics: Diagnostic[];
  /** Schemas read from source, by `$id`. Plugins write through `publishSchema`. */
  schemas: Record<string, unknown>;
  /** Schemas derived from TypeScript types, keyed by `$id`. */
  schemaRegistry: Map<string, JsonSchema>;
  /** The `//` comment ranges of each file, read once for every pass that looks for ignore comments. */
  lineComments: Map<ts.SourceFile, readonly ts.CommentRange[]>;
  /** A base class of `classNode` is `baseName` as `packageName` declares it; a class of that name declared elsewhere is none. */
  isSubclassOf(classNode: ts.ClassDeclaration, baseName: string, packageName: string): boolean;
  once<T>(compute: (ctx: ExtractorContext) => T): T;
}

/** Symbol-based so instantiated generics (`Base<string>`) pass while anonymous object types do not. */
export function isClassOrInterfaceType(type: ts.Type): boolean {
  return !!type.symbol && !!(type.symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface));
}

export type Extractor<T> = (ctx: ExtractorContext, file: ts.SourceFile) => T[];

export type NamedClass = ts.ClassDeclaration & { name: ts.Identifier };

export const isNamedClass = (node: ts.Node): node is NamedClass => ts.isClassDeclaration(node) && node.name !== undefined;

/** Calls `each` for `root` and every node below it, a parent before its children, in source order. */
export function walk(root: ts.Node, each: (node: ts.Node) => void): void {
  each(root);
  ts.forEachChild(root, (child) => walk(child, each));
}

/** Every named class of `file` that `wanted` accepts, nested ones included, in source order. */
export function classesIn(file: ts.SourceFile, wanted: (node: NamedClass) => boolean = () => true): NamedClass[] {
  const out: NamedClass[] = [];
  walk(file, (node) => {
    if (isNamedClass(node) && wanted(node)) out.push(node);
  });
  return out;
}

/** The top-level named classes of `file` with the decorator `pick` finds; an abstract one only with `withAbstract`. */
export function decoratedClasses(file: ts.SourceFile, pick: (node: NamedClass) => DecoratorInfo | undefined, withAbstract = false): Array<{ node: NamedClass; decorator: DecoratorInfo }> {
  return file.statements.flatMap((st) => {
    if (!isNamedClass(st) || (!withAbstract && isAbstractClass(st))) return [];
    const decorator = pick(st);
    return decorator ? [{ node: st, decorator }] : [];
  });
}

function ownerName(node: ts.Node): string | undefined {
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    if ((ts.isClassLike(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current)) && current.name) return current.name.text;
  }
  return undefined;
}

export interface ContextOptions {
  schemaDerivation?: boolean;
  /** `spinajs.compilerPlugins` of the analysed package; `@spinajs/*` when not given. */
  trusted?: PackageList;
  /** Schema hooks of the plugins that run, in run-list order. */
  schemaHooks?: readonly SchemaHooks[];
}

function closureFragment(root: string, name: string): ManifestFragment | undefined {
  const packageJson = closurePackageJson(root, name);
  if (packageJson === undefined || !existsSync(packageJson)) return undefined;
  const manifest = (JSON.parse(readFileSync(packageJson, 'utf8')) as { spinajs?: { manifest?: string } }).spinajs?.manifest;
  return manifest ? readFragment(join(dirname(packageJson), manifest)) : undefined;
}

const isSchema = (value: unknown): value is JsonSchema => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The context of one plugin or engine step: the shared one with its own `sections` and its own memo. */
export function pluginContext(base: Omit<ExtractorContext, 'sections' | 'once'>, sections: Readonly<PluginOutput>): ExtractorContext {
  const computed = new Map<unknown, unknown>();
  const ctx: ExtractorContext = {
    ...base,
    sections,
    once<T>(compute: (own: ExtractorContext) => T): T {
      if (!computed.has(compute)) computed.set(compute, compute(ctx));
      // Keyed by the function that produced the value, so the value has that function's return type.
      return computed.get(compute) as T;
    },
  };
  return ctx;
}

export function createContext(loaded: LoadedProgram, packageName: string, packageRoot: string, options: ContextOptions = {}): ExtractorContext {
  const root = resolve(packageRoot);
  const { checker } = loaded;
  const diagnostics: Diagnostic[] = [];
  const schemaRegistry = new Map<string, JsonSchema>();
  const schemaDerivation = options.schemaDerivation ?? true;
  const schemaHooks = options.schemaHooks ?? [];
  const pluginHandlers = schemaHooks.flatMap((hook) => hook.handlers ?? []);
  const schemaOwners = new Map<string, ts.Type>();
  const hintSources = new Map<string, SourceRef>();

  const sourceRef = (node: ts.Node): SourceRef => {
    const sf = node.getSourceFile();
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return { file: relative(root, resolve(sf.fileName)).replaceAll('\\', '/'), line: line + 1, col: character + 1, package: packageName };
  };

  const push =
    (severity: Diagnostic['severity']) =>
    (code: string, message: string, node?: ts.Node): void => {
      diagnostics.push({ code, severity, message, ...(node ? { source: sourceRef(node) } : {}) });
    };

  const inPackage = (node: ts.Node): boolean => {
    const rel = relative(root, resolve(node.getSourceFile().fileName));
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('node_modules');
  };
  const reportedLookalikes = new Set<string>();
  const ignoredMarkers = new Set<string>();
  const markers = createMarkerReader(checker, options.trusted ?? packageList(DEFAULT_COMPILER_PLUGINS), (node, owner) => {
    const own = inPackage(node);
    const key = own ? node.getSourceFile().fileName : owner;
    if (ignoredMarkers.has(key)) return;
    ignoredMarkers.add(key);
    push('info')('PLG010', `@spinajs markers of ${owner} are ignored: add "${owner}" to spinajs.compilerPlugins in package.json to make them count`, own ? node : undefined);
  });

  const textOf = (payload: ts.Type): string =>
    wrapperName(checker, payload, schemaHooks) ?? checker.typeToString(payload, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);

  const typeRef = (type: ts.Type, node: ts.Node, nameHint?: string, derive: Pick<DeriveOptions, 'excludeMembersOf'> = {}): TypeRef => {
    const payload = unwrapTransparent(checker, type, schemaHooks);
    const bare = wrapperName(checker, payload, schemaHooks);
    const ref: TypeRef = { text: textOf(payload) };
    if (!schemaDerivation || bare || payload.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return ref;

    const derivation: DeriveOptions = {
      idPrefix: `spinajs/${packageName}/`,
      maxDepth: 20,
      // A type declared outside the package is reported at its use site, so fragments do not depend on the install layout.
      sourceRef: (n) => sourceRef(inPackage(n) ? n : node),
      foreignOwner: (n) => (inPackage(n) ? undefined : ownerName(n)),
      owners: schemaOwners,
      excludeMembersOf: (declaration) => isQueueFrameworkMember(declaration) || schemaHooks.some((hook) => hook.excludeMember?.(declaration, checker) === true),
      handlers: pluginHandlers,
      ...derive,
    };
    const result = deriveSchema(checker, payload, node, derivation, schemaRegistry);
    diagnostics.push(...result.diagnostics);
    let id = result.id;
    if (!id && nameHint) {
      id = `spinajs/${packageName}/${sanitizeName(nameHint)}`;
      const body: JsonSchema = { $id: id, ...result.schema };
      const existing = schemaRegistry.get(id);
      if (existing && JSON.stringify(existing) !== JSON.stringify(body)) {
        const first = hintSources.get(id);
        const here = sourceRef(node);
        push('warning')('SCH005', `schema id ${id} is produced by two different types, first at ${first ? `${first.file}:${first.line}` : 'an earlier use'}, again at ${here.file}:${here.line}`, node);
      }
      schemaRegistry.set(id, body);
      if (!hintSources.has(id)) hintSources.set(id, sourceRef(node));
    }
    if (id) ref.schema = id;
    return ref;
  };

  const info = push('info');
  const runtimeTypeFields = (type: ts.Type, node: ts.Node): RuntimeTypeFields => runtimeRefOf(type, node, { checker, packageName, packageRoot: root, inPackage, info });

  const sourceFiles = [...loaded.sourceFiles].sort((a, b) => compareStrings(a.fileName, b.fileName));
  const schemas: Record<string, unknown> = {};
  const filesBySource = new Map<string, ts.SourceFile>();
  const fragments = new Map<string, ManifestFragment | undefined>();

  const nodeAt = <N extends ts.Node>(source: SourceRef, guard: (node: ts.Node) => node is N): N | undefined => {
    if (source.package !== packageName) return undefined;
    if (filesBySource.size === 0) for (const file of sourceFiles) filesBySource.set(sourceRef(file).file, file);
    const file = filesBySource.get(source.file);
    if (file === undefined || source.line > file.getLineStarts().length) return undefined;
    const position = file.getPositionOfLineAndCharacter(source.line - 1, source.col - 1);
    let found: N | undefined;
    const visit = (node: ts.Node): void => {
      if (found !== undefined || position < node.getFullStart() || position >= node.getEnd()) return;
      if (node.getStart(file) === position && guard(node)) found = node;
      else ts.forEachChild(node, visit);
    };
    ts.forEachChild(file, visit);
    return found;
  };

  const dependencyFragment = (name: string): ManifestFragment | undefined => {
    if (!fragments.has(name)) fragments.set(name, closureFragment(root, name));
    return fragments.get(name);
  };

  const schema = (id: string): JsonSchema | undefined => {
    const published = schemas[id];
    return schemaRegistry.get(id) ?? (isSchema(published) ? published : undefined);
  };

  return pluginContext(
    {
      program: loaded.program,
      checker,
      packageName,
      packageRoot: root,
      markers,
      sourceFiles,
      diagnostics,
      schemas,
      sourceRef,
      nodeAt,
      dependencyFragment,
      schemaRegistry,
      lineComments: new Map(),
      typeRef,
      plainTypeRef: (type) => ({ text: textOf(unwrapTransparent(checker, type, schemaHooks)) }),
      runtimeRef: (type, node) => runtimeTypeFields(type, node).ref,
      runtimeTypeFields,
      publishSchema: (id, published) => {
        schemas[id] = published;
      },
      schema,
      isSubclassOf: (classNode, baseName, basePackage) => {
        const base = baseClassOf(checker, checker.getTypeAtLocation(classNode));
        if (base === undefined) return false;
        if (extendsFrameworkClass(checker, base, baseName, basePackage)) return true;
        // A vendored copy without package.json, an ambient shim or a renamed fork is the framework's class to the runtime.
        const lookalike = classNamedInChain(checker, base, baseName);
        const key = `${classNode.getSourceFile().fileName}:${classNode.pos}:${baseName}`;
        if (lookalike !== undefined && classNode.name !== undefined && inPackage(classNode) && !reportedLookalikes.has(key)) {
          reportedLookalikes.add(key);
          info('CMP011', `${classNode.name.text} extends a class named ${baseName} declared in ${declaringPackage(lookalike)}, not the one of ${basePackage}: it is not treated as one`, classNode);
        }
        return false;
      },
      info,
      warn: push('warning'),
      error: push('error'),
    },
    {},
  );
}
