# Marking tools

`@AiTool` marks a method as a tool for AI agents: a route of your controller, or a method of a service. `aiToolForRoute` marks a route of a controller you do not own. A mark only declares the tool. It changes nothing about the method.

## How it works

1. `AiTool(options)` checks `options.name` against the [tool name rule](01-tool-names.md) and throws `InvalidArgument` for a bad name. This runs when the module loads.
2. On the method, the decorator records the class under the tool name in the value map `AI_TOOL_TARGETS` of the root container. A name that another class or a [function tool](05-function-tools.md) has throws `InvalidArgument`.
3. It stores a frozen copy of the options on the class, under the method name.
4. `aiToolForRoute(controller, handler, options)` does the same three steps for the class `controller` and the method name `handler`. Route marks are kept apart from the marks of `@AiTool`.
5. Whoever reads the marks decides what each tool is and runs it: see [Reading the marks](04-reading-the-marks.md).

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@AiTool(options)` | An instance method of any class | [`AiToolOptions`](02-tool-options.md) | Declares the method as a tool |

Two functions go with it:

| Function | Returns | Use it for |
| --- | --- | --- |
| `aiToolForRoute(controller, handler, options)` | Nothing | A route of a controller that a package ships |
| `fromArg(arg, type)` | `ToolArgResource` | The `resource` of an `access` rule, when its id is an argument of the tool |

What a mark states depends on where it sits:

| Mark on | `access` | `effect` when absent |
| --- | --- | --- |
| A route with `@Access` | Leave it out: the route keeps its own access rule | Decided by the HTTP verb |
| A route without `@Access` | State it; it only says who may see the tool | Decided by the HTTP verb |
| A method of a service | Mandatory: the method has no guard of its own | `write` |

## Important behaviour

- A mark exists once its module is imported. A module that nothing imports declares no tool.
- The package checks the name and nothing else about the options. It does not check `access`, call the method or look for the route.
- One tool name belongs to one class or one function tool in a process. The same name on a second one throws `InvalidArgument` at import. This includes a subclass that marks an overridden method: give the override its own name.
- The same name on two members of one class is not refused at import; a reader sees two marks.
- A module loaded twice in one process, for example from `src/` and from `lib/` of one package, declares its tools on two classes. The second import throws, because the names are taken.
- A second `aiToolForRoute` for the same controller and handler replaces the options of the first. It does not replace a mark of `@AiTool`: both stay.
- When that second call gives another name, the old name stays taken in `AI_TOOL_TARGETS`, without a mark.
- `@AiTool` on a static method throws `InvalidArgument`. On a property that is not a method it is not refused at run time.
- `aiToolForRoute` does not check that the controller has the handler.
- A mark on a route of an abstract base controller is a route tool of the subclass at run time, but `spinajs build` [records it as a service tool](06-compiler-plugin.md#important-behaviour). Use `aiToolForRoute` on the subclass.
- The stored options are a frozen shallow copy: `access`, `input` and `output` are still the objects you passed.

## Best practices

- Mark the route when the operation has one. The route already states who may call it and what it takes.
- Give a marked service method one parameter: an object with the arguments by name. `input` describes that object, and `fromArg('id', 'invoice')` names its key `id`.
- Call `aiToolForRoute` in a module your app imports at start, next to the import of the controller.
- State `effect: 'read'` on a service method that only reads. Without it the tool counts as one that changes data.

## Examples

### Mark a route of your own controller

The route keeps `@Access` as its access rule, so the mark states no `access`.

```ts sample
import { AiTool } from '@spinajs/ai-tools';
import { Access, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Ok, Param, Post } from '@spinajs/http';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Post(':id/reminders')
  @Access('invoices:remind', { resource: fromParam('id', 'invoice') })
  @AiTool({ name: 'invoices.remind', description: 'Sends a payment reminder for one overdue invoice' })
  public remind(@Param() id: string) {
    return new Ok({ id, reminded: true });
  }
}
```

### Declare a tool for a route of a controller a package ships

```ts sample
import { aiToolForRoute } from '@spinajs/ai-tools';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';

// Stands for a controller that a package ships. In your app, import it from that package.
@BasePath('teams')
export class TeamsController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([]);
  }
}

aiToolForRoute(TeamsController, 'list', { name: 'teams.list', description: 'Lists the teams the caller may see', effect: 'read', access: { permission: 'teams:read' } });
```

### Mark a method of a service

The permission is checked on the invoice whose id is the argument `id`.

```ts sample
import { AiTool, fromArg } from '@spinajs/ai-tools';
import { Injectable } from '@spinajs/di';

@Injectable()
export class InvoiceNotes {
  @AiTool({
    name: 'invoices.notes.add',
    description: 'Adds an internal note to one invoice',
    access: { permission: 'invoices:update', resource: fromArg('id', 'invoice') },
    input: { type: 'object', properties: { id: { type: 'number' }, text: { type: 'string' } }, required: ['id', 'text'] },
    output: { type: 'object', properties: { id: { type: 'number' }, added: { type: 'boolean' } }, required: ['id', 'added'] },
  })
  public add(args: { id: number; text: string }): { id: number; added: boolean } {
    return { id: args.id, added: args.text.length > 0 };
  }
}
```

## Related

- [Tool options](02-tool-options.md): every option of a mark and the forms of `access`.
- [Reading the marks](04-reading-the-marks.md): what a mark stores and how to read it.
- [Protecting routes](../authz-http/01-protecting-routes.md): `@Access`, the access rule of a marked route.
- [Controllers and routing](../http/02-controllers-and-routing.md): the routes a mark can sit on.
