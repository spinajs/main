# Reading the marks

`aiToolMarksOf(Class)` returns the marks of one class. The value map `AI_TOOL_TARGETS` names every class that carries a mark, by tool name. Use them in code that acts on the marks: a list for an admin screen, a check in a test, a runtime.

## How it works

1. A mark stores its options in a descriptor on the class, under the key `AI_TOOL_DESCRIPTOR` ([Descriptor inheritance](../di/14-descriptor-inheritance.md)).
2. It records the class under the tool name in the value map `AI_TOOL_TARGETS` of the root container ([Values and value maps](../di/09-values-and-value-maps.md)).
3. `aiToolMarksOf(Class)` reads the descriptor of the class and of the classes it extends. It returns one `AiToolMark` per marked member and stores nothing.
4. `container.get(AI_TOOL_TARGETS)` returns the map, or `undefined` when nothing is marked. A child container sees the map of the root.

| Export | What it is |
| --- | --- |
| `aiToolMarksOf(Class)` | The marks of the class: `@AiTool` marks first, then `aiToolForRoute` marks |
| `AiToolMark` | `{ kind, target, member, options }`; `target` is the class you asked for |
| `AI_TOOL_TARGETS` | The token of the map from tool name to class; its key is `'__ai_tool_targets__'` |
| `AI_TOOL_DESCRIPTOR`, `IAiToolDescriptor` | The key and the shape of the descriptor. Read it with `aiToolMarksOf` |

| `kind` | Made by | `member` |
| --- | --- | --- |
| `method` | `@AiTool` | The method name |
| `route` | `aiToolForRoute` | The handler name |

A `method` mark is a route tool when its member is a mounted route, and a service tool otherwise. The reader decides which; this package cannot tell. For an option the mark leaves out, the reader takes the value of `AI_TOOL_DEFAULTS`.

## Important behaviour

- A subclass has the marks of the classes it extends. Its own mark of a member replaces the inherited one.
- A subclass returns an inherited mark under a name that the map gives to the base class. To list each tool once, walk the map and take the mark of that name from its class, as the second example does.
- The value type of the map also allows a function tool. Narrow a value with `isConstructor` of `@spinajs/di` before you pass it to `aiToolMarksOf`.
- `DI.clearRegistry()` and `DI.clear()` drop the map. `DI.clearCache()` and `DI.dispose()` keep it. `aiToolMarksOf` reads the marks of a class in both cases.
- `dispose()` of a test app in root scope puts the map back as it was when the app was created ([createTestApp](../testing/01-create-test-app.md)). Marks made at import stay. A mark made while the app was live leaves the map and stays on its class.
- A mark made on a base class after a subclass got a mark of its own is not inherited by that subclass. This concerns `aiToolForRoute` for a base controller that is called after a subclass was marked.

## Examples

### Check in a test what a service declares

```ts sample
import { AI_TOOL_DEFAULTS, AiTool, aiToolMarksOf } from '@spinajs/ai-tools';

export class InvoiceArchive {
  @AiTool({ name: 'invoices.archive', description: 'Moves one paid invoice to the archive', access: { permission: 'invoices:archive' } })
  public archive(args: { id: number }): { archived: number } {
    return { archived: args.id };
  }
}

export const declared = aiToolMarksOf(InvoiceArchive).map((mark) => ({
  name: mark.options.name,
  member: mark.member,
  effect: mark.options.effect ?? AI_TOOL_DEFAULTS.effect,
}));
// [{ name: 'invoices.archive', member: 'archive', effect: 'write' }]
```

### List every marked method and route of the process

```ts sample
import { Autoinject, Container, Injectable, isConstructor } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { AI_TOOL_TARGETS, aiToolMarksOf } from '@spinajs/ai-tools';
import type { AiToolMark } from '@spinajs/ai-tools';

@Injectable()
export class MarkedOperations {
  @Autoinject(Container)
  protected Container: IContainer;

  public all(): AiToolMark[] {
    const marks: AiToolMark[] = [];
    for (const [name, target] of this.Container.get(AI_TOOL_TARGETS) ?? []) {
      if (!isConstructor(target)) continue;
      const mark = aiToolMarksOf(target).find((candidate) => candidate.options.name === name);
      if (mark) marks.push(mark);
    }
    return marks;
  }
}
```

## Related

- [Marking tools](03-marking-tools.md): how a mark is made.
- [Tool options](02-tool-options.md): the options a mark carries, and `AI_TOOL_DEFAULTS`.
- [Values and value maps](../di/09-values-and-value-maps.md): how the map behind `AI_TOOL_TARGETS` is stored and read.
