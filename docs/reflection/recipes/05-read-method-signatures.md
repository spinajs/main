# Read method signatures from a TypeScript file

Build tooling that needs what runtime metadata loses: parameter names, optional markers and declared return types. `TypescriptCompiler` parses one `.ts` file and returns the method declarations of a named class as TypeScript AST nodes.

## When to use

- A build or CI check over your source, eg. every public service method declares its return type.
- Generating docs, client stubs or a command list from the classes as written.
- Not at request time: parsing a file costs as much as compiling it and its imports.

## What you need

- Packages: `@spinajs/reflection`, `typescript` (an optional peer dependency; install it next to the package)
- Import from the `@spinajs/reflection/typescript` subpath. The package root never loads `typescript`.

## Steps

1. Create one `TypescriptCompiler` per file. The constructor builds the TypeScript program; reuse the instance for every class in that file.
2. Call `getClassMembers(className)` and cast the result to `Map<string, ts.MethodDeclaration>`.
3. Inspect each node with the `ts` API. For source text, slice the file with the node's `pos` and `end`: `node.getText()` without a source file throws, because the program has no parent pointers.
4. Report and set a non-zero exit code when the check fails.

```ts sample
import { readFileSync } from 'fs';
import ts from 'typescript';
import { TypescriptCompiler } from '@spinajs/reflection/typescript';

const isHidden = (method: ts.MethodDeclaration): boolean =>
  method.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword) ?? false;

/** Public methods of `className` that rely on an inferred return type, as `name (line N)`. */
export function methodsWithoutReturnType(file: string, className: string): string[] {
  const source = readFileSync(file, 'utf8');
  const methods = new TypescriptCompiler(file).getClassMembers(className) as Map<string, ts.MethodDeclaration>;

  if (methods.size === 0) {
    throw new Error(`class ${className} with methods not found in ${file}`);
  }

  return [...methods.entries()]
    .filter(([name, method]) => !name.startsWith('#') && !isHidden(method) && method.type === undefined)
    .map(([name, method]) => `${name} (line ${source.slice(0, method.name.end).split('\n').length})`);
}

const checks = [
  { file: 'src/services/InvoiceService.ts', className: 'InvoiceService' },
  { file: 'src/services/PaymentService.ts', className: 'PaymentService' },
];

for (const { file, className } of checks) {
  for (const problem of methodsWithoutReturnType(file, className)) {
    console.error(`${file}: ${className}.${problem} has no declared return type`);
    process.exitCode = 1;
  }
}
```

## How it works

- `new TypescriptCompiler(file)` calls `ts.createProgram([file], { module: NodeNext, target: Latest })`. No `tsconfig.json` is read, so path aliases do not apply.
- `getClassMembers(className)` walks the top-level statements of the file, finds every class declaration with that name and stores each `MethodDeclaration` under its name. A computed name is stored under its source text, eg. `[Symbol.iterator]`; a `#private` method under `#name`.
- Constructors, properties, getters and setters are not in the map. A missing file or class gives an empty map, not an error.

See [TypeScript source inspection](../06-typescript-source-inspection.md) for the full table of what the map holds.

## Variations

- **List parameters for docs or client stubs.** Map `method.parameters` to name, optional flag (`questionToken` or `initializer`) and type text. [TypeScript source inspection](../06-typescript-source-inspection.md#typescriptcompiler-extend-it) has a complete reader built as a `TypescriptCompiler` subclass.
- **Async methods.** `method.modifiers` holds `ts.SyntaxKind.AsyncKeyword` for an `async` method; check it together with `method.type` to require `Promise<...>` return types.

## Pitfalls

- **One instance per file.** The constructor parses the file and everything it imports. Building a new compiler per class or per call multiplies that cost.
- **An empty map is silent.** A typo in the class name or path returns no methods. Check `size`, as the sample does, so a renamed class does not turn the check green.
- **Only top-level classes.** A class inside a `namespace`, a function or a class expression is not found.
- **Overloads appear once.** The map keeps the last declaration under a name, which is the implementation.

## See also

- [TypeScript source inspection](../06-typescript-source-inspection.md)
- [Controller cache and CLI](../../http/21-controller-cache-and-cli.md): how `@spinajs/http` caches controller source data
