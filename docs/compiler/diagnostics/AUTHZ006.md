# AUTHZ006

**`runAs(SYSTEM)` without a literal reason.** Severity: warning. Reported by: `spinajs doctor`, from the findings `spinajs build` records.

## What it finds

An entry point that reaches `runAs(SYSTEM, reason, fn)` whose reason is not a string literal.

## Why it matters

Inside the callback every check allows and no query is filtered. The reason is what a reviewer and the audit log see for that; a reason built at run time cannot be read in the code, and the build cannot record it. See [Authz flow findings](../authz-flow.md#scope).

## Example

```ts sample
// src/controllers/ledger.ts
import { SYSTEM, authz } from '@spinajs/authz';
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Ok, Param, Post } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('ledger_entries')
@AccessResource('ledger')
export class LedgerEntry extends ModelBase<LedgerEntry> {
  @Primary()
  public Id: number;

  public Month: string;

  public Closed: boolean;
}

@BasePath('ledger')
export class LedgerController extends BaseController {
  @Post('close/:month')
  @Access('ledger:update')
  public async close(@Param() month: string) {
    await authz().runAs(SYSTEM, `close ${month}`, async () => LedgerEntry.update({ Closed: true }).where('Month', month));
    return new Ok();
  }
}
```

## Fix

Give a literal reason that says why the work needs `SYSTEM`; keep the run-time values in the callback:

```ts sample
// src/controllers/ledger.ts
import { SYSTEM, authz } from '@spinajs/authz';
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Ok, Param, Post } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('ledger_entries')
@AccessResource('ledger')
export class LedgerEntry extends ModelBase<LedgerEntry> {
  @Primary()
  public Id: number;

  public Month: string;

  public Closed: boolean;
}

@BasePath('ledger')
export class LedgerController extends BaseController {
  @Post('close/:month')
  @Access('ledger:update')
  public async close(@Param() month: string) {
    await authz().runAs(SYSTEM, 'closes the ledger of a month', async () => LedgerEntry.update({ Closed: true }).where('Month', month));
    return new Ok();
  }
}
```

## Output

```text
warning AUTHZ006 src/controllers/ledger.ts:23:11  route POST /ledger/close/:month runs as SYSTEM with no literal reason; path: LedgerController.close
```

## Related

- [AUTHZ001](AUTHZ001.md) and [AUTHZ002](AUTHZ002.md): queries without a scope.
- [Authz flow findings](../authz-flow.md).
- [All diagnostic codes](README.md).
