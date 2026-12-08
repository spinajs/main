import { ts } from './ts.js';

/**
 * Has a callable `then`, as `await` requires.
 * Answers for `type` as given: a caller splits a union or intersection first.
 */
export function isAwaitable(checker: ts.TypeChecker, type: ts.Type): boolean {
  const then = checker.getNonNullableType(type).getProperty('then');
  return then !== undefined && checker.getTypeOfSymbol(then).getCallSignatures().length > 0;
}

/**
 * Has a `[Symbol.asyncIterator]` member, as `for await` requires. The checker names that member `__@asyncIterator@<id>`.
 * Answers for `type` as given: a caller splits a union or intersection first.
 */
export function isAsyncIterable(checker: ts.TypeChecker, type: ts.Type): boolean {
  return checker
    .getNonNullableType(type)
    .getProperties()
    .some((property) => property.name.startsWith('__@asyncIterator'));
}

/** The members a nullable union adds. */
export const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined;

/** A type reference: a generic instantiation (`Foo<string>`, `T[]`), a class, or an interface with an implicit `this` type argument. */
export const isReference = (type: ts.Type): type is ts.TypeReference => (type.flags & ts.TypeFlags.Object) !== 0 && ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;
