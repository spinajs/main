---
"@spinajs/reflection": major
---

`TypescriptCompiler` is removed, and `@spinajs/reflection` no longer uses `typescript`. In 3.x the class was exported from the package root, `import { TypescriptCompiler } from '@spinajs/reflection'`. Migration: parse the file with the compiler API. `new TypescriptCompiler(file).getClassMembers('Orders')` becomes `ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)`, then the `ts.isMethodDeclaration` members of the `ts.isClassDeclaration` statement named `Orders`. That is a list, not a `Map`: for a `Map` by name use `new Map(methods.map((m) => [m.name.getText(), m]))`, where a quoted name keeps its quotes. A class that is not in the file gives no statement, not an empty `Map`.

`glob` is imported on the first directory scan, never when listing from the manifest.
