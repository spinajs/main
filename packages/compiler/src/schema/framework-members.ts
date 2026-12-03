import ts from 'typescript';
import { dirname, join } from 'node:path';
import { baseChain } from '../symbols.js';

const FRAMEWORK_BASES = new Set(['QueueMessage', 'QueueEvent', 'QueueJob']);
export interface OwningPackage {
  name: string;
  root: string;
  /** `package.json#spinajs.manifest`: the package ships a manifest fragment */
  fragment?: string;
}

type PackageJson = { name?: string; spinajs?: { manifest?: string } };

const packages = new Map<string, OwningPackage | undefined>();

function readPackage(manifest: string): PackageJson {
  try {
    // `?? {}`: a file that holds `null` parses, and reading `.name` of it would throw outside this `try`.
    return (JSON.parse(ts.sys.readFile(manifest) ?? '{}') ?? {}) as PackageJson;
  } catch {
    return {};
  }
}

function packageAt(directory: string): OwningPackage | undefined {
  if (packages.has(directory)) return packages.get(directory);
  // A nested package.json can be a nameless `{ "type": ... }` marker; the name lives further up.
  const manifest = join(directory, 'package.json');
  const pkg = ts.sys.fileExists(manifest) ? readPackage(manifest) : {};
  const parent = dirname(directory);
  const found = pkg.name ? { name: pkg.name, root: directory, fragment: pkg.spinajs?.manifest } : parent !== directory ? packageAt(parent) : undefined;
  packages.set(directory, found);
  return found;
}

/** The package whose `package.json` is the nearest one with a name above `file`. */
export function owningPackage(file: string): OwningPackage | undefined {
  return packageAt(dirname(file));
}

/** The npm package whose files declare `node`, or the file name when no package.json names one. */
export function declaringPackage(node: ts.Node): string {
  const file = node.getSourceFile().fileName;
  return owningPackage(file)?.name ?? file;
}

export function isDeclaredIn(declaration: ts.Node | undefined, packageName: string): boolean {
  return !!declaration && owningPackage(declaration.getSourceFile().fileName)?.name === packageName;
}

/** Members of the `@spinajs/queue` base classes are framework plumbing, not part of a message payload. */
export function isQueueFrameworkMember(declaration: ts.Declaration): boolean {
  const owner = declaration.parent;
  if (!ts.isClassLike(owner) || !owner.name || !FRAMEWORK_BASES.has(owner.name.text)) return false;
  return isDeclaredIn(declaration, '@spinajs/queue');
}

/** The instantiated base class, e.g. `Response<Buffer>` for `class BufferResponse extends Response<Buffer>`. */
export function baseClassOf(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  const symbol = type.getSymbol();
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Class)) return undefined;
  const declared = checker.getDeclaredTypeOfSymbol(symbol);
  return declared.flags & ts.TypeFlags.Object ? checker.getBaseTypes(declared as ts.InterfaceType)[0] : undefined;
}

/** `type` is the class `className` of `packageName` or extends it; matched by declaring package so a user class of the same name does not count. */
export function extendsFrameworkClass(checker: ts.TypeChecker, type: ts.Type, className: string, packageName: string): boolean {
  for (const current of [type, ...baseChain(checker, type)]) {
    const symbol = current.getSymbol();
    if (!symbol || !(symbol.flags & ts.SymbolFlags.Class)) return false;
    if (symbol.name === className && isDeclaredIn(symbol.declarations?.[0], packageName)) return true;
  }
  return false;
}

/** The declaration of the first class named `className` in the chain from `type`, whoever declares it. */
export function classNamedInChain(checker: ts.TypeChecker, type: ts.Type, className: string): ts.Declaration | undefined {
  let current: ts.Type | undefined = type;
  for (let hops = 0; current && hops < 32; hops++) {
    const symbol = current.getSymbol();
    if (!symbol || !(symbol.flags & ts.SymbolFlags.Class)) return undefined;
    if (symbol.name === className) return symbol.declarations?.[0];
    current = baseClassOf(checker, current);
  }
  return undefined;
}

/** Symbol-keyed members have an internal name (`__@metadata@<id>`) built from a process-wide counter, so it differs between builds. */
export const isSymbolKeyed = (property: ts.Symbol): boolean => (property.escapedName as string).startsWith('__@');
