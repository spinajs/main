# SOCK004

**Contract of a socket controller cannot be resolved.** Severity: warning. Reported by: `spinajs build`.

## What it finds

The contract named in `@SocketController(prefix, { contract })` that the build cannot resolve: it is not a `const` of this package that `defineContract()` returns, and no dependency with a manifest fragment exports it. The controller is left unbound in the manifest.

## Why it matters

An unbound controller is not checked against its contract: [SOCK001](SOCK001.md)-[SOCK003](SOCK003.md) never run for it, and the manifest records no contract to enforce. At run time `system.manifest.mode: require` refuses to boot it ("contract of X is not in the manifest").

A contract imported from another package is resolved through that package's manifest fragment (`package.json#spinajs.manifest`), by package and export name. See [SOCK001-SOCK006 details](../doctor.md#sock001-sock006-details).

## Example

```ts sample
// src/sockets/drafts.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface DraftInput {
  text: string;
}

export type DraftsContract = { commands: { 'drafts.add': [DraftInput, DraftInput] }; events: {} };

const contractFor = () => defineContract<DraftsContract>();

export const draftsContract = contractFor();

@SocketController('drafts', { contract: draftsContract })
@SocketAccess('drafts:write')
export class DraftsSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() draft: DraftInput): Promise<DraftInput> {
    return draft;
  }
}
```

## Fix

Declare the contract with `const` and a direct `defineContract()` call (an explicit id, `defineContract('<id>')`, keeps it stable across renames), or export it from a package that ships a manifest fragment:

```ts sample
// src/sockets/drafts.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface DraftInput {
  text: string;
}

export type DraftsContract = { commands: { 'drafts.add': [DraftInput, DraftInput] }; events: {} };

export const draftsContract = defineContract<DraftsContract>('drafts.v1');

@SocketController('drafts', { contract: draftsContract })
@SocketAccess('drafts:write')
export class DraftsSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() draft: DraftInput): Promise<DraftInput> {
    return draft;
  }
}
```

## Output

```text
warning SOCK004 src/sockets/drafts.ts:14 cannot resolve the contract bound to this socket controller: draftsContract is neither a defineContract() const in this package (a let or var may be reassigned, so it is not read) nor exported by a dependency with a manifest fragment; give it an explicit id with defineContract('<id>') or export it from a package with a manifest fragment
```

## Related

- [Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts).
- [SOCK005](SOCK005.md): two contracts with one id.
- [All diagnostic codes](README.md).
