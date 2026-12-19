# Roll the claim back with the work it guards

A bank statement import writes one ledger row per statement line. `run()` alone guarantees "at least once": a process that dies after the rows are committed and before the reply is stored leaves the import to run again. When the guarded work is only database writes, claim the key inside the same transaction. The claim, the rows and the stored reply then commit together or roll back together, so a statement is booked once even across a crash.

## When to use

- The guarded work writes only to the database that holds `__idempotency`.
- A crash between the work and the stored reply must not let the work run a second time.
- A concurrent duplicate may wait for the first to commit instead of being told to retry.

## What you need

- Packages: `@spinajs/idempotency`, `@spinajs/orm` and a driver
- `db.Aliases.idempotency` naming the connection of your models (default `default`). A claim joins only a transaction open on its own connection.
- The setup of [Run an operation once per key](01-run-an-operation-once.md#what-you-need)

## Steps

1. Open the transaction with `Model.transaction()` and call `run()` inside it. Every statement of the claim, of the function and of the stored reply joins the transaction.

2. Retry the whole transaction when the claim throws `IdempotencyClaimConflict`. The database already rolled it back.

```ts sample
import { DI } from '@spinajs/di';
import { IdempotencyClaimConflict, IdempotencyService } from '@spinajs/idempotency';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('ledger_entries')
export class LedgerEntry extends ModelBase<LedgerEntry> {
  @Primary()
  public Id: number;

  public StatementId: string;

  public Cents: number;

  public Text: string;
}

export interface StatementLine {
  cents: number;
  text: string;
}

const ATTEMPTS = 3;

export async function importStatement(statementId: string, lines: StatementLine[]): Promise<number> {
  const idempotency = await DI.resolve(IdempotencyService);

  for (let attempt = 1; ; attempt++) {
    try {
      return await LedgerEntry.transaction(async () => {
        const outcome = await idempotency.run(
          { namespace: 'ledger:statement-import' },
          statementId,
          async () => {
            for (const line of lines) {
              await LedgerEntry.create({ StatementId: statementId, Cents: line.cents, Text: line.text });
            }
            return lines.length;
          },
          {
            ttl: '90d',
            toReply: (count) => ({ kind: 'imported', body: count }),
            fromReply: (reply) => reply.body as number,
          },
        );
        return outcome.value;
      });
    } catch (err) {
      if (err instanceof IdempotencyClaimConflict && attempt < ATTEMPTS) {
        continue;
      }
      throw err;
    }
  }
}
```

## How it works

| Situation | Outside a transaction | Inside the transaction |
| --- | --- | --- |
| The process dies after the work | Work committed, key claimed until its lease ends, then the work runs again | Work, claim and reply roll back together; the next call runs on a clean state |
| A concurrent duplicate | `IdempotencyInFlight` at once | Waits on the row until the first commits, then replays its reply (or runs, if it rolled back) |
| Two claims deadlock, or Postgres refuses one in `REPEATABLE READ` or `SERIALIZABLE` | not applicable | `IdempotencyClaimConflict` (`retryable: true`); the database rolled the transaction back |

`OrmIdempotencyStore` runs every statement on the connection's open transaction, as any model does. After an insert that found the key taken, it reads the row with a shared lock, so it sees a claim committed after its snapshot. Details: [Transactions](../README.md#transactions) and [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md).

## Variations

- **A side effect outside the database.** Take the `driver` from `LedgerEntry.transaction(async (driver) => ...)` and call `driver.Transactions.afterCommit()` inside the function you pass to `run()`. The side effect then runs once the rows and the claim are committed, and not for a replay. A crash right after the commit loses it.
- **Answer HTTP clients the same way.** On a route, answer `IdempotencyClaimConflict` with 409 and `Retry-After`, never a 500: the client's retry is safe. `@Idempotent()` does this itself with `idempotency.claim-conflict`.

## Pitfalls

- **Retry the whole transaction, never only the claim.** After `IdempotencyClaimConflict` the database already rolled the transaction back. Catch it outside `transaction()` and start a new one, as the loop does.
- **Keep other work off the claim's transaction.** A request-wide transaction (a middleware or policy that opens one) makes every claim join it: duplicates wait on the row for the whole request.
- **A long transaction holds the row.** Duplicates wait until it ends, so keep the guarded work short. For minutes of work, claim outside the transaction: [Guard a long operation with its lease](03-guard-a-long-operation.md).
- **Models on another connection do not join.** Their writes commit on their own, and the claim gives them only the "at least once" guarantee of [Run an operation once per key](01-run-an-operation-once.md).

## See also

- [Transactions](../README.md#transactions)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
- [Run an operation once per key](01-run-an-operation-once.md)
