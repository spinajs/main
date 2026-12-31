# Function tools

`defineAiTool(options)` declares a plain function as a tool for AI agents. Use it for an operation that is not a method of a class: TypeScript has no decorators on functions.

## How it works

1. `defineAiTool(options)` runs when its module is imported. It checks `options.name` against the [tool name rule](01-tool-names.md) and throws `InvalidArgument` for a bad name.
2. It builds the tool, `{ name, options }`, and freezes it. `options` of the tool is a frozen copy of the options you passed, and `options.run` is your function, unchanged.
3. It records the tool under its name in the value map `AI_TOOL_TARGETS` of the root container. A name that a marked class or another function tool has throws `InvalidArgument`.
4. It returns the tool, typed `AiFunctionTool<A, R>`: `A` is the argument type of `run`, `R` its result.

The options are `AiFunctionToolOptions<A, R>`: the [options of a mark](02-tool-options.md), with `access` and `effect` mandatory, and `run`.

| Option | Type | Meaning |
| --- | --- | --- |
| `access` | As on any mark | Mandatory: a function has no guard of its own |
| `effect` | `'read' \| 'write'` | Mandatory |
| `run` | `(args: A) => R \| Promise<R>` | Mandatory: the function the tool runs |

## Important behaviour

- The package does not call `run` and does not check `access`. Whoever reads the tool does.
- Only the name is checked when the module loads. `access`, `effect` and `run` are required by the type, so plain JavaScript can leave them out.
- The type of `args` is not taken from `input`. Annotate the parameter of `run`.
- The copy of the options is shallow: `access`, `input` and `output` are still the objects you passed.
- A tool exists once its module is imported. Export it from a module the app loads.
- One name means one tool per process. A module that is loaded twice throws on the second load.
- `DI.clearRegistry()` and `DI.clear()` drop the map with every entry in it: see [Values and value maps](../di/09-values-and-value-maps.md).
- `dispose()` of a [test app](../testing/01-create-test-app.md) in root scope removes a tool whose module was first imported while the app was live. Import the module at the top of the test file.

## Examples

### Declare a VAT rate lookup as a tool

```ts sample
import { defineAiTool } from '@spinajs/ai-tools';

const rates = new Map<string, number>([
  ['DE', 19],
  ['PL', 23],
]);

export const vatRate = defineAiTool({
  name: 'tax.rate',
  description: 'VAT rate for a country code, 0 for an unknown country',
  effect: 'read',
  access: { permission: 'tax:read' },
  input: { type: 'object', properties: { country: { type: 'string' } }, required: ['country'] },
  output: { type: 'number' },
  run: ({ country }: { country: string }) => rates.get(country) ?? 0,
});

// Your own code can call the function too.
export const rate = vatRate.options.run({ country: 'PL' }); // 23
```

### List the function tools of the process

A value of `AI_TOOL_TARGETS` is a class with marked methods or routes, or a function tool. The function tools are the values that are not classes.

```ts sample
import { Autoinject, Container, Injectable, isConstructor } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { AI_TOOL_TARGETS } from '@spinajs/ai-tools';
import type { AiFunctionTool } from '@spinajs/ai-tools';

@Injectable()
export class FunctionToolList {
  @Autoinject(Container)
  protected Container: IContainer;

  public all(): AiFunctionTool<never, unknown>[] {
    const tools: AiFunctionTool<never, unknown>[] = [];
    for (const target of this.Container.get(AI_TOOL_TARGETS)?.values() ?? []) {
      if (!isConstructor(target)) tools.push(target);
    }
    return tools;
  }
}
```

## Related

- [Marking tools](03-marking-tools.md): `@AiTool` and `aiToolForRoute`, for a method or a route.
- [Tool options](02-tool-options.md): every option of a mark and the forms of `access`.
- [Reading the marks](04-reading-the-marks.md): how to read the classes in the same map.
