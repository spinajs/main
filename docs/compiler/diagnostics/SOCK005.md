# SOCK005

**Contract id declared twice.** Severity: error. Reported by: `spinajs doctor`.

## What it finds

Two `defineContract` declarations that share one contract id.

## Why it matters

An explicit id stays exactly as written in the manifest, across the app and its packages, and a controller is bound to its contract by that id. Two contracts under one id make that binding ambiguous: with `system.manifest.mode: require` the boot fails, with `prefer` it logs a warning. See [Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts).

## Example

```ts sample
// src/sockets/contracts.ts
import { defineContract } from '@spinajs/http-socket-common';

export interface Report {
  text: string;
}

export const reportsContract = defineContract<{ commands: { 'reports.add': [Report, Report] }; events: {} }>('reports');

export const archivedReportsContract = defineContract<{ commands: { 'archive.add': [Report, Report] }; events: {} }>('reports');
```

## Fix

Give each contract a unique id. A version suffix (`.v1`) leaves room for the next version of the same contract:

```ts sample
// src/sockets/contracts.ts
import { defineContract } from '@spinajs/http-socket-common';

export interface Report {
  text: string;
}

export const reportsContract = defineContract<{ commands: { 'reports.add': [Report, Report] }; events: {} }>('reports.v1');

export const archivedReportsContract = defineContract<{ commands: { 'archive.add': [Report, Report] }; events: {} }>('archived-reports.v1');
```

## Output

```text
error   SOCK005  src/sockets/contracts.ts:9:14  socket contract id reports is declared more than once; give each defineContract a unique id
```

## Related

- [Typed contracts](../../http-socket-common/06-typed-contracts.md).
- [SOCK004](SOCK004.md): a contract the build cannot resolve.
- [All diagnostic codes](README.md).
