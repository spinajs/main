# SOCK006

**`$data` pointer that a client can skip.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A `$data` pointer in a contract payload schema that names no property, or an optional one.

## Why it matters

A `$data` rule reads its value from the payload. When the named field is absent, Ajv skips the rule without an error: a client that omits `low` sends any `high` it likes. A typo in the pointer skips the rule for every client. The client owns such a rule, so it relates two fields a client sends and is never a limit. See [Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts).

## Example

```ts sample
// src/sockets/ranges.ts
import { defineContract } from '@spinajs/http-socket-common';
import { Schema } from '@spinajs/validation';

@Schema({
  $id: 'app/Range',
  type: 'object',
  properties: { low: { type: 'number' }, high: { type: 'number', minimum: { $data: '1/low' } } },
  required: ['high'],
})
export class Range {
  public low?: number;
  public high: number;
}

export const rangesContract = defineContract<{ commands: { 'ranges.set': [Range, Range] }; events: {} }>('ranges.v1');
```

## Fix

Make the referenced field required and typed:

```ts sample
// src/sockets/ranges.ts
import { defineContract } from '@spinajs/http-socket-common';
import { Schema } from '@spinajs/validation';

@Schema({
  $id: 'app/Range',
  type: 'object',
  properties: { low: { type: 'number' }, high: { type: 'number', minimum: { $data: '1/low' } } },
  required: ['low', 'high'],
})
export class Range {
  public low: number;
  public high: number;
}

export const rangesContract = defineContract<{ commands: { 'ranges.set': [Range, Range] }; events: {} }>('ranges.v1');
```

Do not use `$data` for `pattern` or `format`: the client would supply the regular expression or the format.

## Output

```text
warning SOCK006  src/sockets/ranges.ts:15:14  ranges.v1: ranges.set: $data pointer 1/low names optional property low: a client that omits it skips the rule
```

## Related

- [SOCK001-SOCK006 details](../doctor.md#sock001-sock006-details) in `spinajs doctor`.
- [Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts).
- [All diagnostic codes](README.md).
