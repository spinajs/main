# Tool names

A tool name identifies one tool in a process and in every list an agent sees. Use the rule when you name a tool, and `toolGroupOf` when you sort or filter tools by group.

## How it works

1. A name has two or more parts separated by dots, for example `invoices.remind` or `teams.members.add`.
2. A part starts with a lower-case letter and continues with lower-case letters and digits.
3. A name has at most `TOOL_NAME_MAX` (48) characters.
4. The first part is the group. The groups in `RESERVED_TOOL_GROUPS`, `agent` and `dev`, are kept for built-in tools.

| Export | What it is |
| --- | --- |
| `TOOL_NAME` | Steps 1 and 2 as a frozen `RegExp` |
| `TOOL_NAME_MAX` | The longest name, in characters |
| `RESERVED_TOOL_GROUPS` | The groups that no app or package may use |
| `toolGroupOf(name)` | The first part of a name |

## Important behaviour

- `TOOL_NAME` checks the form only. A name can pass it and still be too long or in a reserved group.
- `TOOL_NAME` has no flags, so `test()` keeps no state between calls.
- `toolGroupOf` does not validate: for a text without a dot it returns the whole text.

## Best practices

- Start with the package or module that owns the operation: `invoices.remind`, not `remind.invoice`. The tools of one group then stay together.
- Name the operation, not the route or the method: `teams.members.add`, not `teams.post`.

## Examples

### Apply all three checks to a name

```ts sample
import { RESERVED_TOOL_GROUPS, TOOL_NAME, TOOL_NAME_MAX, toolGroupOf } from '@spinajs/ai-tools';

export function toolNameProblem(name: string): string | undefined {
  if (!TOOL_NAME.test(name)) return 'Use lower-case parts separated by dots, such as invoices.remind';
  if (name.length > TOOL_NAME_MAX) return `Use at most ${TOOL_NAME_MAX} characters`;
  if (RESERVED_TOOL_GROUPS.has(toolGroupOf(name))) return `The group ${toolGroupOf(name)} is reserved`;
  return undefined;
}
```

## Related

- [Tool options](02-tool-options.md): where the name is given.
