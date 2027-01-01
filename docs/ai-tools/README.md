# `@spinajs/ai-tools`

Declarations that say which operations of an app or package an AI agent may call as tools. Mark a route or a service method with `@AiTool`, a route of a controller you do not own with `aiToolForRoute`, declare a plain function with `defineAiTool`, and read them back. A mark only declares: nothing in the package calls a tool, checks an access rule or talks to a model.

## Install

```sh
npm install @spinajs/ai-tools
```

## Features

| Feature | What it does |
| --- | --- |
| [Marking tools](03-marking-tools.md) | Mark a route or a service method with `@AiTool`, or a route you do not own |
| [Tool names](01-tool-names.md) | Name a tool so that every reader accepts it, and find its group |
| [Tool options](02-tool-options.md) | Describe a tool: text, effect, access, schemas and the origin of its result |
| [Reading the marks](04-reading-the-marks.md) | Read the marks of one class, or of every marked class of the process |
| [Function tools](05-function-tools.md) | Declare a plain function as a tool with `defineAiTool` |
| [The compiler plugin](06-compiler-plugin.md) | Records the marks in the manifest section `aiTools`; needs `spinajs build` |
| [Doctor rules](07-doctor-rules.md) | See what `spinajs doctor` reports about the AI tools of an app; needs `spinajs build` |

## Quick start

A service method declared as a tool, and its mark read back:

```ts sample
import { AiTool, aiToolMarksOf, fromArg } from '@spinajs/ai-tools';

export class InvoiceReminders {
  @AiTool({
    name: 'invoices.remind',
    description: 'Sends a payment reminder for one overdue invoice',
    access: { permission: 'invoices:remind', resource: fromArg('id', 'invoice') },
    input: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
    output: { type: 'object', properties: { reminded: { type: 'number' } }, required: ['reminded'] },
  })
  public remind(args: { id: number }): { reminded: number } {
    return { reminded: args.id };
  }
}

// Your own code calls the method as before. The mark only declares it.
export const names = aiToolMarksOf(InvoiceReminders).map((mark) => mark.options.name); // ['invoices.remind']
```

## Not in this package

No runtime: no MCP server, no agent, no call of a model and no check of a permission. The runtime that reads these declarations and runs the tools is a commercial product; write to spinajs@coderush.pl.

## Related packages

- [`@spinajs/http`](../http/README.md): the controllers and routes a mark can sit on.
- [`@spinajs/authz-http`](../authz-http/README.md): `@Access`, the access rule of a marked route.
- [`@spinajs/di`](../di/README.md): the container whose value map lists the marked classes and the function tools.
- [`@spinajs/authz`](../authz/README.md): defines the permissions that an `access` option names.
- [`@spinajs/validation`](../validation/README.md): `@Schema`, for a class given as `input` or `output`.
