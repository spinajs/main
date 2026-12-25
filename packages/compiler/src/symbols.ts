import { baseChain, type ts } from '@spinajs/compiler-api';

export { baseChain, classChain, ownMethodOf, resolveAlias, unwrapExpression, valueSymbolAt } from '@spinajs/compiler-api';

/** What `find` gives for `symbol` or else for the nearest class of its base chain. */
export function nearestInChain<T>(symbol: ts.Symbol, checker: ts.TypeChecker, find: (owner: ts.Symbol) => T | undefined): T | undefined {
  const declared = checker.getDeclaredTypeOfSymbol(symbol);
  for (const current of [declared, ...baseChain(checker, declared)]) {
    const owner = current.getSymbol();
    if (!owner) return undefined;
    const found = find(owner);
    if (found !== undefined) return found;
  }
  return undefined;
}
