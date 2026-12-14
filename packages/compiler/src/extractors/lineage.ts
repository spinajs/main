import { ts } from '@spinajs/compiler-api';
import { baseChain } from '../symbols.js';
import type { NamedClass } from '../context.js';

export interface Ancestor<T> {
  entry: T;
  declaration: ts.ClassDeclaration;
}

const declaredTypeOf = (cls: ts.ClassDeclaration, checker: ts.TypeChecker): ts.Type | undefined => {
  const symbol = cls.name && checker.getSymbolAtLocation(cls.name);
  return symbol && checker.getDeclaredTypeOfSymbol(symbol);
};

/** The type of `member` as `cls` sees it: a generic base's member is instantiated with what `cls` binds. */
export function methodTypeOf(cls: ts.ClassDeclaration, member: string, checker: ts.TypeChecker): ts.Type | undefined {
  const type = declaredTypeOf(cls, checker);
  const prop = type && checker.getPropertyOfType(type, member);
  return prop && checker.getTypeOfSymbolAtLocation(prop, cls);
}

/** The closest class up the `extends` chain for which `entryOf` has an entry; classes without one are walked through. */
function nearestAncestor<T>(node: ts.ClassDeclaration, checker: ts.TypeChecker, entryOf: (decl: ts.ClassDeclaration) => T | undefined): Ancestor<T> | undefined {
  const declared = declaredTypeOf(node, checker);
  for (const base of declared ? baseChain(checker, declared) : []) {
    const declaration = base.getSymbol()?.declarations?.find(ts.isClassDeclaration);
    if (!declaration) return undefined;
    const entry = entryOf(declaration);
    if (entry !== undefined) return { entry, declaration };
  }
  return undefined;
}

/**
 * Every entry with what its ancestors contribute, in input order. Entries are resolved ancestors first, each once; an
 * ancestor without an entry here is looked up with `external`.
 */
export function withInherited<T extends object>(
  entries: readonly T[],
  checker: ts.TypeChecker,
  declarationOf: (entry: T) => NamedClass | undefined,
  external: (decl: ts.ClassDeclaration) => T | undefined,
  inherit: (own: T, node: NamedClass, ancestor: Ancestor<T>) => T,
): T[] {
  const byDeclaration = new Map<ts.ClassDeclaration, T>();
  for (const entry of entries) {
    const declaration = declarationOf(entry);
    if (declaration) byDeclaration.set(declaration, entry);
  }
  const resolved = new Map<T, T>();
  const effective = (entry: T): T => {
    const known = resolved.get(entry);
    if (known) return known;
    const node = declarationOf(entry);
    const ancestor = node && nearestAncestor(node, checker, (decl) => {
      const local = byDeclaration.get(decl);
      return local ? effective(local) : external(decl);
    });
    const result = node && ancestor ? inherit(entry, node, ancestor) : entry;
    resolved.set(entry, result);
    return result;
  };
  return entries.map(effective);
}
