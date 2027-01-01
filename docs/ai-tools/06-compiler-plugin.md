# The compiler plugin

`@spinajs/ai-tools` ships a compiler plugin. `spinajs build` runs it for a package that has `@spinajs/ai-tools` in its dependency closure, and it records the tools the package marks in the manifest section `aiTools`. Use the section to review marked operations in a [manifest diff](../manifest/diff-and-ci.md#ai-tools).

## How it works

1. `spinajs build` finds the plugin through `spinajs.compiler` in the `package.json` of `@spinajs/ai-tools`, see [Compiler plugins](../compiler/06-compiler-plugins.md). The default allow list `@spinajs/*` covers it.
2. The plugin reads the source of the package that is built and runs none of it. It finds `@AiTool(options)` on a method, `aiToolForRoute(Controller, 'handler', options)` and `defineAiTool(options)` by the function `@spinajs/ai-tools` declares, whatever name it is imported under.
3. It writes one entry per mark to `aiTools`. A mark it cannot read or place is a build error and gets no entry.

The plugin is the subpath `@spinajs/ai-tools/compiler`. The package entry does not import it, so nothing of it loads when an app runs. `@spinajs/compiler-api`, `@spinajs/manifest` and `@spinajs/util` are optional peer dependencies: `@spinajs/compiler` brings them to a build.

## What a mark becomes

| Mark | `target` of the entry |
| --- | --- |
| `@AiTool` on a method that is the handler of a route of its controller | `{ kind: 'route', controller, handler, route }`. `route` is the id of the route, `GET /invoices/:id` |
| `@AiTool` on any other method | `{ kind: 'service', className, member }` |
| `aiToolForRoute(Controller, 'handler', options)` | `{ kind: 'route', controller, handler, route }`, for a controller of the package or of a dependency that ships a manifest fragment |
| `defineAiTool(options)` | `{ kind: 'function' }`, with `export` when the call is the value of `export const <name> = defineAiTool(...)` |

| Field | Value |
| --- | --- |
| `name`, `description`, `title` | As the mark states them |
| `effect` | The value of the mark. Without one: `read` for a `GET`, `HEAD` or file route, `write` for every other route and for every tool that is not a route |
| `origin` | The value of the mark, else `untrusted` |
| `access` | `{ permissions, resource?, domain? }` or `{ public }`. `permission` of the mark becomes the list `permissions`. `resource` is read from `fromArg(arg, type)` and from `{ type, id }` |
| `inputSchema`, `outputSchema` | The `$id` of a schema of the manifest. A class gives its derived schema, and none in a build with `--no-schemas`. A JSON Schema literal is published as `spinajs/<package>/aiTools/<tool name>/input` or `/output` |
| `source` | Where the mark is written |

## Build errors

Each one is an error, so `spinajs build` fails, and the mark gets no entry:

- [AIT100](../compiler/diagnostics/AIT100.md): the build cannot read the mark.
- [AIT101](../compiler/diagnostics/AIT101.md): `aiToolForRoute` names no route the build knows.
- [AIT102](../compiler/diagnostics/AIT102.md): a `PUT`, `PATCH` or `DELETE` route is marked as a read.

## Important behaviour

- Whether a method mark is a route tool depends on the routes of its controller only, never on `access`.
- `@AiTool` on a route of an abstract base controller is recorded as a **service** tool of the base, with the effect `write` even for a `GET` when the mark states none. A doctor rule for service tools judges it, while a reader of the running app sees a route of the subclass. Mark the route with `aiToolForRoute` on the subclass instead. The fragment of a SpinaJS package has the same entry for a mark in its own controller outside its `controllers` dirs.
- `aiToolForRoute` on an abstract base is an `AIT101` in the package that declares the base. For a base of a dependency it records a route of the base, which no app serves.
- The options are read where the mark is written. A value may be a literal, a `const` (also an imported one), an enum member, or a constant of a dependency whose type is one string. The compiler also reports the info [CMP001](../compiler/diagnostics/CMP001.md) for a value it cannot read.
- Every member of the options and of `access` is written as `name: value`. A spread or a shorthand member is an `AIT100`. `run` of `defineAiTool` is **not** read and may be a method.
- A mark on a method of a class without a name, or on a property that holds an arrow function, is **not** recorded and **not** reported.
- `export` of a function tool is recorded only for `export const <name> = defineAiTool(...)`. A tool exported by an `export { name }` list or as the default has no `export` in its entry.
- A tool that a dependency marks in its own source is in the fragment the dependency was built with.
- A duplicate name and a missing `access` are **not** judged at build time: see [Doctor rules](07-doctor-rules.md).

## Examples

### What the build records for a service method

```ts sample title="src/invoice-tools.ts"
import { AiTool, fromArg } from '@spinajs/ai-tools';

export class InvoiceView {
  public Id = 0;
  public Status = '';
}

export class InvoiceTools {
  @AiTool({
    name: 'billing.invoice.get',
    description: 'Reads one invoice.',
    effect: 'read',
    access: { permission: 'invoice:read', resource: fromArg('id', 'invoice') },
    output: InvoiceView,
  })
  public async get(input: { id: number }): Promise<InvoiceView> {
    return Object.assign(new InvoiceView(), { Id: input.id });
  }
}
```

The entry in the fragment of the package `app`:

```json
{
  "name": "billing.invoice.get",
  "target": { "kind": "service", "className": "InvoiceTools", "member": "get" },
  "effect": "read",
  "origin": "untrusted",
  "access": { "permissions": ["invoice:read"], "resource": { "type": "invoice", "arg": "id" } },
  "outputSchema": "spinajs/app/InvoiceView",
  "description": "Reads one invoice.",
  "source": { "file": "src/invoice-tools.ts", "line": 9, "col": 3, "package": "app" }
}
```

## Related

- [Marking tools](03-marking-tools.md) and [Function tools](05-function-tools.md): the marks this plugin reads.
- [Compiler plugins](../compiler/06-compiler-plugins.md): how a plugin is found, allowed and run.
- [AI tool facts](../manifest/07-recorded-facts.md#ai-tool-facts): the fields of an entry of `aiTools`.
