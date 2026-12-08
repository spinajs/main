---
"@spinajs/compiler-api": minor
"@spinajs/compiler": patch
---

`@spinajs/compiler-api` now holds the helpers a compiler plugin needs: `resolveAlias`, `unwrapExpression`, `baseChain`, `classChain`, `ownMethodOf`, the marker functions, `isAwaitable` / `isAsyncIterable`, `isReference`, `NULLISH`, `decoratorsOf`, `literalValue`, `initializerOf`, `calleeName`, `propertyNameText`, `propertyInitializer`, `declaredDecorator`, `isFunctionOf`, `owningPackage`, `declaringPackage` and `extendsFrameworkClass`. The compiler imports them from it. No behaviour changes.
