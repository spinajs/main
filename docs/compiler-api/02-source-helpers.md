# Source helpers

Functions that read the TypeScript syntax tree and its type checker. They answer three questions: which package does this name come from, what value is written here, and what does this class extend. A plugin has the checker in `ctx.checker`.

## Match by the declaring package

A name in the source proves nothing: `@Get` can be a decorator of the app, and `import { Get as Read }` hides the real one. These functions follow imports and re-exports to the declaration and compare the name of the npm package that holds it.

| Function | Returns |
| --- | --- |
| `declaredDecorator(node, packageName, names, ctx)` | The first decorator of `node` that `packageName` declares under one of `names`: `{ name, decorator }` |
| `decoratorOrigin(decorator, ctx)` | `{ name, package }` of a decorator's function |
| `originOf(expr, ctx)` | The same for any expression that names something |
| `isFunctionOf(callee, name, packageName, checker)` | Whether a call's callee is that function. A renamed import counts; `x.name` counts only under the declared name |
| `extendsFrameworkClass(checker, type, className, packageName)` | Whether `type` is that class or extends it, at any depth |
| `isDeclaredIn(declaration, packageName)` | Whether the declaration lies in that package |
| `declaringPackage(node)` | The package name of the node's file; the file name when no `package.json` names one |
| `owningPackage(file)` | An `OwningPackage`: `name`, `root`, and `fragment` when the package ships one. A `package.json` without a `name` is skipped |
| `programDeclares(program, packageName)` | Whether any file of the program belongs to the package. Use it to stop early |

```ts sample title="src/compiler/publishers.ts"
import { isFunctionOf, programDeclares, ts, type PluginContext } from '@spinajs/compiler-api';

/** Every call of `publish()` from `@acme/events`, under any import name. */
export function publishCalls(ctx: PluginContext): ts.CallExpression[] {
  if (!programDeclares(ctx.program, '@acme/events')) return [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isFunctionOf(node.expression, 'publish', '@acme/events', ctx.checker)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  ctx.sourceFiles.forEach(visit);
  return calls;
}
```

## Decorators

`decoratorsOf(node)` lists the decorators of a node as `DecoratorInfo`: `name`, `args` and `node`. `name` is the text in the source, so a renamed import shows its local name. Use `declaredDecorator()` to decide, and `args` to read.

## Literal values

`literalValue(expr, ctx)` gives the value an expression has, without running it.

| Source | Value |
| --- | --- |
| A string, a template without `${}`, a number, a negative number, `true`, `false`, `null` | The value |
| An array or object literal, with spreads and shorthand members | An array or object of the values |
| The name of a `const`, also an imported one; an enum member | The value it was given |
| A `const` declared in a `.d.ts`, or a member of a constant object (`PERMISSIONS.read`), whose type is one string: `as const`, `readonly`, `Object.freeze({ … })` | That string |
| The name of a class | The class name as a string |
| `(x)`, `x as T`, `x satisfies T`, `x!`, `Object.freeze(x)` | The value of `x` |
| Anything else: a call, a `let`, a template with `${}`, a member whose type is not one string (`LIMITS.max`, or a member of an object without `as const`) | `undefined`, and the info [CMP001](../compiler/diagnostics/CMP001.md) through `ctx.info` |

- A missing argument gives `undefined` without an info. So `undefined` means "not written" or "not readable"; look at `expr` to tell them apart.
- In an object, a member whose value cannot be read is present as `undefined`. A method and a member with an unreadable computed key are left out. In an array an unreadable element keeps its place as `undefined`.
- Every call reports again. Read an expression once and keep the result.
- A `let` or `var` is never read, as it may be reassigned.

| Function | Returns |
| --- | --- |
| `initializerOf(symbol, ctx)` | The expression a `const` was given, through an import |
| `propertyInitializer(object, name)` | The expression of `name: expr` in an object literal. Shorthand, spread and method members are not seen |
| `propertyNameText(name)` | The text of a property name; the source text of a computed one |
| `calleeName(expr)` | The last name of `a` or `x.a` |
| `identifierName(expr)`, `isArrayOfType(expr)` | The same, and it looks into `Array.ofType(X)`, which gives `X` |
| `valueSymbolAt(checker, node)` | The symbol of the variable an identifier reads, also for the shorthand `{ schema }` |

## Classes and types

| Function | Returns |
| --- | --- |
| `resolveAlias(checker, symbol)` | The declared symbol behind an import or re-export |
| `unwrapExpression(expr)` | The expression without parentheses, `as`, `satisfies`, `!` and `<T>` |
| `baseClassOf(checker, type)` | The direct base class with its type arguments: `Response<Buffer>` |
| `baseChain(checker, type)` | All base types, nearest first, without `type`. For a class only what `extends` names: an interface merged into the class is not a base |
| `classChain(checker, cls)` | A class declaration and those it extends. A base without a class declaration is left out |
| `ownMethodOf(cls, name)` | A method the class itself declares, never an inherited one |
| `isAwaitable(checker, type)`, `isAsyncIterable(checker, type)` | Whether `await` or `for await` works on the type |
| `isReference(type)` | Whether the type is a generic instance, class or interface, so that it can have type arguments |
| `NULLISH` | The flags of `null` and `undefined`, to test `type.flags` |
| `isSymbolKeyed(property)` | Whether a member's key is a symbol. Leave such members out: their internal name differs between builds |
| `docText(text)` | A comment with LF line ends and trimmed, so that a Windows checkout gives the same manifest |

`isAwaitable()` and `isAsyncIterable()` answer for the type as it is. Split a union first: `Promise<A> | B` as a whole is not awaitable.

## Markers

A package can put `@spinajs <role> [value]` in the doc comment of its own declarations, so that the compiler knows what they mean ([Declaration markers](../compiler/markers.md)). In a plugin, `ctx.markers` is a ready `MarkerReader`.

| Member | Returns |
| --- | --- |
| `declaration(node, role)` | The marker value on this node, `''` for a marker without one, `undefined` for no marker |
| `symbol(symbol, role)` | The same for a symbol, through imports and on either half of a merged class and interface |
| `type(type, role)` | The value on the type or the nearest base type that has one |
| `markedType(type, role)` | The same as a `MarkedType`: `value`, the `declaration`, and the `typeArguments` the asked type gives it |

- A marker counts only when the plugin list matches the package that declares it. `createMarkerReader(checker, trusted, onIgnored?)` builds a reader for another list, and tells `onIgnored` of each one it skips.
- `markerValues('0,2')` gives `['0', '2']`; it gives `[]` for no value and no marker.
- `MARKER_TAG` is the tag name, `spinajs`.

## Important behaviour

- `owningPackage()` keeps its answers per folder for the life of the process. A test that rewrites a `package.json` needs another folder.
- `CMP001` is an info: it does not fail `spinajs build`. Report a warning of your own when your plugin needs the value.

## Patterns and antipatterns

```ts
// Don't: also matches @Audited of the app, and misses `import { Audited as Log }`
const audited = decoratorsOf(node).find((d) => d.name === 'Audited');

// Do
const audited = declaredDecorator(node, '@acme/audit', ['Audited'], ctx);
```

```ts
// Don't: SyntaxKind of another TypeScript version
import ts from 'typescript';

// Do
import { ts } from '@spinajs/compiler-api';
```

## Related

- [The plugin contract](01-plugin-contract.md)
- [Compiler plugins](../compiler/06-compiler-plugins.md)
