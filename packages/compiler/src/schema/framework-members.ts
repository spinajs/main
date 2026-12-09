import ts from 'typescript';
import { baseClassOf, isDeclaredIn } from '@spinajs/compiler-api';

export { baseClassOf, declaringPackage, extendsFrameworkClass, isDeclaredIn, isSymbolKeyed, owningPackage, type OwningPackage } from '@spinajs/compiler-api';

const FRAMEWORK_BASES = new Set(['QueueMessage', 'QueueEvent', 'QueueJob']);

/** Members of the `@spinajs/queue` base classes are framework plumbing, not part of a message payload. */
export function isQueueFrameworkMember(declaration: ts.Declaration): boolean {
  const owner = declaration.parent;
  if (!ts.isClassLike(owner) || !owner.name || !FRAMEWORK_BASES.has(owner.name.text)) return false;
  return isDeclaredIn(declaration, '@spinajs/queue');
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
