import { DEFAULT_COMPILER_PLUGINS, createMarkerReader, packageList, ts, type MarkerReader, type PackageList } from '@spinajs/compiler-api';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Diagnostic, RuntimeTypeRef, SourceRef, TypeRef } from '@spinajs/manifest';
import type { DecoratorInfo } from './decorators.js';
import { isAbstractClass } from './extractors/abstract.js';
import type { LoadedProgram } from './program.js';
import { runtimeRefOf, type RuntimeTypeFields } from './runtime-ref.js';
import { deriveSchema, type DeriveOptions, type JsonSchema } from './schema/derive.js';
import { baseClassOf, classNamedInChain, declaringPackage, extendsFrameworkClass, isQueueFrameworkMember } from './schema/framework-members.js';
import { sanitizeName } from './schema/naming.js';
import { unwrapTransparent, wrapperName } from './schema/wrappers.js';

export interface ExtractorContext {
  program: ts.Program;
  checker: ts.TypeChecker;
  packageName: string;
  packageRoot: string;
  /** Reads `@spinajs` markers, and only of packages the analysed package's plugin list matches. */
  markers: MarkerReader;
  sourceRef(node: ts.Node): SourceRef;
  typeRef(type: ts.Type, node: ts.Node, nameHint?: string, derive?: Pick<DeriveOptions, 'excludeMembersOf'>): TypeRef;
  /** Type text only, no schema derivation (binary payloads such as uploaded files). */
  plainTypeRef(type: ts.Type): TypeRef;
  /** What decorator metadata would record for `type`; reports TYP001/TYP002 at `node` for a class the runtime cannot import. */
  runtimeRef(type: ts.Type, node: ts.Node): RuntimeTypeRef | undefined;
  /** `runtimeRef`, or the reason there is none, as the fields of a `TypeRef`. */
  runtimeTypeFields(type: ts.Type, node: ts.Node): RuntimeTypeFields;
  diagnostics: Diagnostic[];
  schemas: Record<string, unknown>;
  /** Schemas derived from TypeScript types, keyed by `$id`. */
  schemaRegistry: Map<string, JsonSchema>;
  /** The `//` comment ranges of each file, read once for every pass that looks for ignore comments. */
  lineComments: Map<ts.SourceFile, readonly ts.CommentRange[]>;
  /** A base class of `classNode` is `baseName` as `packageName` declares it; a class of that name declared elsewhere is none. */
  isSubclassOf(classNode: ts.ClassDeclaration, baseName: string, packageName: string): boolean;
  info(code: string, message: string, node?: ts.Node): void;
  warn(code: string, message: string, node?: ts.Node): void;
  error(code: string, message: string, node?: ts.Node): void;
}

/** Symbol-based so instantiated generics (`Base<string>`) pass while anonymous object types do not. */
export function isClassOrInterfaceType(type: ts.Type): boolean {
  return !!type.symbol && !!(type.symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface));
}

export type Extractor<T> = (ctx: ExtractorContext, file: ts.SourceFile) => T[];

export type NamedClass = ts.ClassDeclaration & { name: ts.Identifier };

export const isNamedClass = (node: ts.Node): node is NamedClass => ts.isClassDeclaration(node) && node.name !== undefined;

/** Every named class of `file` that `wanted` accepts, nested ones included, in source order. */
export function classesIn(file: ts.SourceFile, wanted: (node: NamedClass) => boolean): NamedClass[] {
  const out: NamedClass[] = [];
  const visit = (node: ts.Node): void => {
    if (isNamedClass(node) && wanted(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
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
}

export function createContext(loaded: LoadedProgram, packageName: string, packageRoot: string, options: ContextOptions = {}): ExtractorContext {
  const root = resolve(packageRoot);
  const { checker } = loaded;
  const diagnostics: Diagnostic[] = [];
  const schemaRegistry = new Map<string, JsonSchema>();
  const schemaDerivation = options.schemaDerivation ?? true;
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
    wrapperName(checker, payload) ?? checker.typeToString(payload, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);

  const typeRef = (type: ts.Type, node: ts.Node, nameHint?: string, derive: Pick<DeriveOptions, 'excludeMembersOf'> = {}): TypeRef => {
    const payload = unwrapTransparent(checker, type);
    const bare = wrapperName(checker, payload);
    const ref: TypeRef = { text: textOf(payload) };
    if (!schemaDerivation || bare || payload.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return ref;

    const derivation: DeriveOptions = {
      idPrefix: `spinajs/${packageName}/`,
      maxDepth: 20,
      // A type declared outside the package is reported at its use site, so fragments do not depend on the install layout.
      sourceRef: (n) => sourceRef(inPackage(n) ? n : node),
      foreignOwner: (n) => (inPackage(n) ? undefined : ownerName(n)),
      owners: schemaOwners,
      excludeMembersOf: isQueueFrameworkMember,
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

  return {
    program: loaded.program,
    checker,
    packageName,
    packageRoot: root,
    markers,
    diagnostics,
    schemas: {},
    sourceRef,
    schemaRegistry,
    lineComments: new Map(),
    typeRef,
    plainTypeRef: (type) => ({ text: textOf(unwrapTransparent(checker, type)) }),
    runtimeRef: (type, node) => runtimeTypeFields(type, node).ref,
    runtimeTypeFields,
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
  };
}
