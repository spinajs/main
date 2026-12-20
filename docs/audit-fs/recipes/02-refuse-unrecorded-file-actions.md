# Refuse file actions the trail cannot record

Put a sensitive provider on a trail with `onFailure: 'reject'`. Each audited action on it then waits for its event to be stored, and the caller gets an `AuditWriteFailed` when the store cannot take it. Nobody reads a contract without a record of it, even while the audit database is down.

## When to use

- A regulation or a contract says every access to some files must be on record.
- The other providers may keep their cheaper `continue` trail, which never makes a file action wait.
- You want the refused attempts on those files on record too, next to the ones that worked.

## What you need

- Packages: `@spinajs/audit-fs`, `@spinajs/audit`, `@spinajs/audit-orm`, `@spinajs/fs`, `@spinajs/orm`
- The setup of [Record who read and changed files on chosen providers](01-record-file-actions.md).
- For refused attempts: an authorization middleware such as `AuthzFsMiddleware` of `@spinajs/authz-fs` ([Checks on file actions](../../authz-fs/02-checks-on-file-actions.md)).

## Steps

1. Add a trail that rejects, and point the sensitive provider at it with `audit.fs.providers.<name>.trail`. Other listed providers keep `audit.fs.trail`.

```ts sample
import '@spinajs/audit-fs';
import '@spinajs/audit-orm';

export default {
  fs: {
    defaultProvider: 'documents',
    providers: [
      { service: 'fsNative', name: 'documents', basePath: './data/documents' },
      { service: 'fsNative', name: 'contracts', basePath: './data/contracts' },
    ],
  },
  audit: {
    trails: {
      files: { onFailure: 'continue' },
      restricted: { onFailure: 'reject', retry: { attempts: 3, delay: '200ms' } },
    },
    fs: {
      trail: 'files',
      providers: {
        documents: {},
        contracts: { trail: 'restricted', access: ['read', 'stat', 'list', 'write', 'delete', 'share'] },
      },
    },
  },
};
```

2. Migrate the table of the new trail, `audit_restricted`.

```ts sample
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

@Migration('default')
export class AuditRestricted_2026_12_13_00_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_restricted';
  }
}
```

3. Handle `AuditWriteFailed` where a file action on the provider is called. A read that could not be recorded has to fail for the user; tell them to retry later instead of showing a generic error.

```ts sample
import { audit, AuditWriteFailed } from '@spinajs/audit';
import { fsAuditSubject } from '@spinajs/audit-fs';
import { Injectable } from '@spinajs/di';
import { FileSystem, fs } from '@spinajs/fs';

export class ContractsUnavailable extends Error {}

@Injectable()
export class ContractService {
  @FileSystem('contracts')
  protected Contracts: fs;

  public async open(path: string): Promise<Buffer> {
    try {
      return (await this.Contracts.read(path)) as Buffer;
    } catch (err) {
      if (err instanceof AuditWriteFailed) throw new ContractsUnavailable('Contracts cannot be opened right now, try again later');
      throw err;
    }
  }

  public async refusedAttempts(path: string) {
    const events = await audit().trail('restricted').of(fsAuditSubject('contracts', path), { order: 'desc', limit: 200 });
    return events.filter((e) => e.outcome !== 'ok').map((e) => ({ at: e.at, actor: e.actor, action: e.action, outcome: e.outcome }));
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant Caller
  participant P as contracts provider
  participant Z as AuthzFsMiddleware (100)
  participant A as FsAuditMiddleware (900)
  participant S as restricted trail store
  Caller->>P: read('2026/acme.pdf')
  P->>Z: before(ctx)
  P->>P: doRead
  P->>A: after(ctx, result)
  A->>S: record fs.read, confirmed write
  S-->>A: store down after retries
  A-->>P: throws AuditWriteFailed
  P-->>Caller: rejects with AuditWriteFailed
```

- A `reject` trail writes in the confirmed mode: one store write per audited action, retried by the trail's `retry`, before the action returns.
- The `ok` event is written from `after`, once the IO is done. When it cannot be stored, the action rejects with the audit error, reads included.
- A `denied` or `failed` event is written from `failed`, after `AuthzFsMiddleware` refused or the IO threw. The caller gets the action's own error either way.
- When the targets of one action go to several trails (a `copy` from `documents` to `contracts`), every trail gets its events before the rejecting one fails the action.

See [Failure mode per trail](../01-file-actions.md#failure-mode-per-trail) and the write modes in [Trails and guarantees](../../audit/01-trails-and-guarantees.md#write-modes).

## Variations

- **Only part of the accesses.** `access` still applies: `contracts: { trail: 'restricted' }` makes only reads and signed links wait for the store; writes and deletes are not recorded at all.
- **Seal the trail.** `integrity: 'sealed'` on `restricted` adds a hash chain a verifier can recompute. See [Integrity and verification](../../audit/07-integrity-and-verification.md).

## Pitfalls

- **Assuming a write did not happen.** A `write`, `rm` or `copy` whose event could not be stored has already been done when `AuditWriteFailed` arrives. Check the file before you retry a non-idempotent action.
- **Expecting every refused attempt on record.** A `denied` or `failed` event that cannot be stored is dropped: the caller gets the action's own error, and the audit error is logged at `warn` through the `fs` logger.
- **A pool of one connection.** On Postgres, MySQL and MSSQL the confirmed write takes its own connection, so it waits for a caller's open transaction when the pool has one. On sqlite and PGlite it joins an open transaction and rolls back with it. See [A confirmed write inside a transaction](../../audit/01-trails-and-guarantees.md#a-confirmed-write-inside-a-transaction).
- **Hashing the path without `audit.hashKey.secret`.** With `hash: ['data.path']` on the trail the subject then changes with every restart, and `of()` misses older events. Events stored before `data.path` was listed keep the path in clear. Where you can, name sensitive files by an id (`2026/8812.pdf`), not by a person's name. See [Personal paths](../01-file-actions.md#personal-paths).
- **Every action on the provider is slower.** Each one waits for a database write. Keep the rejecting trail to the providers that need it.

## See also

- [File actions](../01-file-actions.md)
- [Record who read and changed files on chosen providers](01-record-file-actions.md)
- [Trails and guarantees](../../audit/01-trails-and-guarantees.md)
- [Checks on file actions](../../authz-fs/02-checks-on-file-actions.md)
