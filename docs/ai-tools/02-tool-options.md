# Tool options

`AiToolOptions` is what a declaration says about a tool: its name, the text an agent reads, whether it changes data, who may call it and what goes in and out.

## How it works

1. The author of an operation writes the options once, next to the operation.
2. A reader of the options, such as a build check, takes the stated values and takes an absent `effect` or `origin` from `AI_TOOL_DEFAULTS`; for a route, `effect` comes from the HTTP verb.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | `string` | none, mandatory | The [tool name](01-tool-names.md) |
| `description` | `string` | none | What the tool does, for the agent that chooses a tool |
| `title` | `string` | none | A short label for lists shown to people |
| `effect` | `'read' \| 'write'` | `'write'`; for an HTTP route, from its verb | Whether a call changes data |
| `access` | `AiToolPermissionAccess \| AiToolPublicAccess` | none | Who may call the tool |
| `input` | `ToolSchemaSource` | none | The schema of the arguments |
| `output` | `ToolSchemaSource` | none | The schema of the result. `spinajs doctor` asks for one on a tool that is not a route, see [Doctor rules](07-doctor-rules.md) |
| `origin` | `'trusted' \| 'untrusted'` | `'untrusted'` | Where the result comes from |

`access` has two forms:

| Form | Example | Meaning |
| --- | --- | --- |
| `AiToolPermissionAccess` | `{ permission: 'invoices:remind' }` | The caller needs the permission; with a list, any one of them |
| `AiToolPublicAccess` | `{ public: 'VAT rates are public' }` | No permission is needed; the text is the reason |

A permission can be checked on one resource: `resource: { type: 'report', id: 'monthly' }` names a fixed one. For a resource whose id is an argument of the tool, write `resource: fromArg('id', 'invoice')`: see [Marking tools](03-marking-tools.md). `domain` names the authorization domain of the permission; leave it out for the [root domain](../authz/05-domains.md).

A `ToolSchemaSource` is a JSON Schema object, or a class that carries [`@Schema`](../validation/03-schema-decorator.md) of `@spinajs/validation`.

## Important behaviour

- The package applies no default, and of the options it checks only `name`, when the mark is made. Whoever reads the options does the rest.
- `AI_TOOL_DEFAULTS` is frozen and is the only copy of the defaults: `{ effect: 'write', origin: 'untrusted' }`.
- Without `effect`, the HTTP verb decides for a route, and any other tool counts as one that changes data. State `effect: 'read'` for a lookup that is not a route.
- `origin: 'untrusted'` means that the result can hold text that somebody outside the app wrote, such as a comment or an email. State `'trusted'` only for data the app itself produces.
- An operation that is not an HTTP route has no access rule of its own, so its options must state `access`. The options of a [function tool](05-function-tools.md) must state both `effect` and `access`.

## Examples

### Options of a lookup with a described result

```ts sample
import type { AiToolOptions } from '@spinajs/ai-tools';

export const overdue: AiToolOptions = {
  name: 'invoices.overdue.list',
  description: 'Lists the invoices that are past their due date',
  effect: 'read',
  access: { permission: ['invoices:read', 'invoices:manage'] },
  output: {
    type: 'array',
    items: { type: 'object', properties: { id: { type: 'number' }, dueDate: { type: 'string' } }, required: ['id', 'dueDate'] },
  },
};
```

## Related

- [Tool names](01-tool-names.md): the rule for `name`.
- [`@spinajs/authz`](../authz/README.md): where permissions and domains are defined.
