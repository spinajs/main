---
"@spinajs/compiler-api": minor
"@spinajs/compiler": patch
---

`@spinajs/compiler-api` now holds the helpers a compiler plugin needs, and they become its public API:

- symbols: `resolveAlias`, `unwrapExpression`, `baseChain`, `classChain`, `ownMethodOf`;
- markers: `declarationMarker`, `symbolMarker`, `markedType`, `typeMarker`, `MARKER_TAG`;
- type shapes: `isAwaitable`, `isAsyncIterable`, `isReference`, `NULLISH`;
- decorators: `decoratorsOf`, `declaredDecorator`, `decoratorOrigin`, `originOf`, `isFunctionOf`, `programDeclares`, `DecoratorInfo`;
- literals: `literalValue`, `initializerOf`, `calleeName`, `identifierName`, `propertyNameText`, `propertyInitializer`, `isArrayOfType`, `LiteralContext`;
- packages: `owningPackage`, `declaringPackage`, `isDeclaredIn`, `baseClassOf`, `extendsFrameworkClass`, `isSymbolKeyed`, `OwningPackage`.

See `docs/compiler-api`. The compiler imports them from it. No behaviour changes.
