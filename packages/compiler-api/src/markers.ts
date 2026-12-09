import type { MarkedType, MarkerReader, PackageList } from './contract.js';
import { declaringPackage } from './packages.js';
import { resolveAlias } from './symbols.js';
import { ts } from './ts.js';
import { isReference } from './type-shapes.js';

/** The JSDoc tag a framework package writes on its own declarations: `@spinajs <role> [value]`. */
export const MARKER_TAG = 'spinajs';

function markerIn(tag: ts.JSDocTag, role: string): string | undefined {
  if (tag.tagName.text !== MARKER_TAG) return undefined;
  // One token: a description on the next line is part of the tag's comment, not of the marker.
  const [name = '', value = ''] = (ts.getTextOfJSDocComment(tag.comment) ?? '').trim().split(/\s+/);
  return name === role ? value : undefined;
}

/** The values of a marker written as a comma list (`0,2`); none for a marker without a value and for no marker. */
export function markerValues(value: string | undefined): string[] {
  return value === undefined || value === '' ? [] : value.split(',');
}

interface Marked {
  readonly value: string;
  readonly declaration: ts.Declaration;
}

/** The arguments of a reference without the trailing `this` argument the checker adds to a base class reference. */
function argumentsOf(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  if (!isReference(type)) return [];
  const all = checker.getTypeArguments(type);
  return all.slice(0, type.target.typeParameters?.length ?? all.length);
}

/**
 * A reader that honours a marker only when `trusted` matches the package that declares it. `onIgnored` is told each
 * declaration whose marker of the asked role was skipped.
 */
export function createMarkerReader(checker: ts.TypeChecker, trusted: PackageList, onIgnored: (declaration: ts.Node, packageName: string) => void = () => undefined): MarkerReader {
  const declaration = (node: ts.Node | undefined, role: string): string | undefined => {
    if (node === undefined) return undefined;
    for (const tag of ts.getJSDocTags(node)) {
      const value = markerIn(tag, role);
      if (value === undefined) continue;
      const owner = declaringPackage(node);
      if (trusted.matches(owner)) return value;
      onIgnored(node, owner);
    }
    return undefined;
  };

  /** A class merged with an interface has a declaration of each; either may carry the marker. */
  const markedSymbol = (symbol: ts.Symbol, role: string): Marked | undefined => {
    const target = resolveAlias(checker, symbol);
    for (const candidate of target.declarations ?? []) {
      const value = declaration(candidate, role);
      if (value !== undefined) return { value, declaration: candidate };
    }
    return undefined;
  };

  const markedType = (type: ts.Type, role: string): MarkedType | undefined => {
    const seen = new Set<ts.Symbol>();
    const visit = (current: ts.Type, typeArguments: readonly ts.Type[]): MarkedType | undefined => {
      const symbol = current.getSymbol() ?? current.aliasSymbol;
      if (symbol === undefined || seen.has(symbol)) return undefined;
      seen.add(symbol);
      const own = markedSymbol(symbol, role);
      if (own !== undefined) return { ...own, typeArguments };
      const declared = checker.getDeclaredTypeOfSymbol(symbol);
      if (!declared.isClassOrInterface()) return undefined;
      const parameters: readonly ts.Type[] = declared.typeParameters ?? [];
      for (const base of checker.getBaseTypes(declared)) {
        // Only an argument that is a parameter itself is mapped; a composed one (`T[]`) keeps the base's own text.
        const mapped = argumentsOf(checker, base).map((argument) => {
          const at = parameters.indexOf(argument);
          return at >= 0 ? (typeArguments.at(at) ?? argument) : argument;
        });
        const inherited = visit(base, mapped);
        if (inherited !== undefined) return inherited;
      }
      return undefined;
    };
    return visit(type, argumentsOf(checker, type));
  };

  return {
    checker,
    declaration,
    symbol: (symbol, role) => (symbol === undefined ? undefined : markedSymbol(symbol, role)?.value),
    markedType,
    type: (type, role) => markedType(type, role)?.value,
  };
}
