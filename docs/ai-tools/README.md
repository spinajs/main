# `@spinajs/ai-tools`

Declarations that say which operations of an app or package an AI agent may call as tools. This package has the rule for tool names and the options that describe a tool. It holds only declarations: nothing in it calls a tool, checks an access rule or talks to a model.

## Install

```sh
npm install @spinajs/ai-tools
```

## Features

| Feature | What it does |
| --- | --- |
| [Tool names](01-tool-names.md) | Name a tool so that every reader accepts it, and find its group |
| [Tool options](02-tool-options.md) | Describe a tool: text, effect, access, schemas and the origin of its result |

## Quick start

The options of a tool that sends a payment reminder, and what a reader of the options takes from them:

```ts sample
import { AI_TOOL_DEFAULTS, TOOL_NAME, toolGroupOf, type AiToolOptions } from '@spinajs/ai-tools';

export const remind: AiToolOptions = {
  name: 'invoices.remind',
  description: 'Sends a payment reminder for one overdue invoice',
  access: { permission: 'invoices:remind' },
};

export const valid = TOOL_NAME.test(remind.name); // true
export const group = toolGroupOf(remind.name); // 'invoices'
export const effect = remind.effect ?? AI_TOOL_DEFAULTS.effect; // 'write'
```

## Not in this package

No runtime: no MCP server, no agent, no call of a model and no check of a permission. The runtime that reads these declarations and runs the tools is a commercial product; write to spinajs@coderush.pl.

## Related packages

- [`@spinajs/authz`](../authz/README.md): defines the permissions that an `access` option names.
- [`@spinajs/validation`](../validation/README.md): `@Schema`, for a class given as `input` or `output`.
