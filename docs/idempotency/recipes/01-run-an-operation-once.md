# Run an operation once per key

A billing job charges each open invoice. It runs again after a crash, an operator re-runs it from the CLI, and a queue may hand it the same message twice. Wrap the charge in `IdempotencyService.run()` with the invoice id as the key: the first call charges, and every repeat while the receipt is kept gets the stored receipt without charging again.

## When to use

- A side effect outside an HTTP route (a job, a CLI command, a scheduled task, your own socket or queue handler) must not repeat when its caller tries again.
- The operation has a business key of its own: an invoice id, an import file's checksum, a provider's event id.
- For an HTTP route whose client sends an `Idempotency-Key` header, use `@Idempotent()` instead: [Make a create route safe to retry](../../http/recipes/07-make-create-safe-to-retry.md).

## What you need

- Packages: `@spinajs/idempotency`; for the default store also an ORM driver and `@spinajs/orm-cli`
- `import '@spinajs/idempotency'` in the app entry before the boot, so the ORM knows the `__idempotency` model and migration.
- For the default store, a `default` connection ([Connections](../../orm/01-connections.md)) and `npx spinajs migrate-up` before the first start: it creates the table, the app never does. The command must load the import too ([`system.cli.imports`](../../cli/01-running-the-cli.md#configuration)). An app without a database sets `idempotency.store: 'MemoryIdempotencyStore'`. See [Choose where keys live and delete expired ones](05-choose-a-store-and-sweep.md).

## Steps

1. Choose the scope of the key. `namespace` names the operation; `principal` names who calls, when that matters; `parts` add more of the caller's scope, such as the tenant. The same key in two scopes is two keys.

2. Map the result to a `StoredReply` (`{ kind, body }`) with `toReply`, and back with `fromReply`. The body is stored as JSON.

3. Set `ttl`: how long a repeat replays the stored reply. Keep it at least as long as anyone may retry the operation.

```ts sample
import '@spinajs/idempotency';
import { Autoinject, DI, Singleton } from '@spinajs/di';
import { IdempotencyService } from '@spinajs/idempotency';

export interface Receipt {
  invoiceId: string;
  chargeId: string;
  cents: number;
  chargedAt: string;
}

export abstract class PaymentGateway {
  public abstract charge(invoiceId: string, cents: number): Promise<{ id: string }>;
}

@Singleton()
export class InvoiceBilling {
  @Autoinject(IdempotencyService)
  protected Idempotency: IdempotencyService;

  @Autoinject(PaymentGateway)
  protected Gateway: PaymentGateway;

  public async charge(tenant: string, invoiceId: string, cents: number): Promise<Receipt> {
    const outcome = await this.Idempotency.run(
      { namespace: 'billing:charge', parts: [`tenant:${tenant}`] },
      invoiceId,
      async () => {
        const charge = await this.Gateway.charge(invoiceId, cents);
        return { invoiceId, chargeId: charge.id, cents, chargedAt: new Date().toISOString() };
      },
      {
        ttl: '30d',
        toReply: (receipt) => ({ kind: 'receipt', body: receipt }),
        fromReply: (reply) => reply.body as Receipt,
      },
    );

    if (outcome.replayed) {
      console.log(`invoice ${invoiceId} was charged before, receipt ${outcome.value.chargeId}`);
    }
    return outcome.value;
  }
}

export async function chargeOpenInvoices(tenant: string, invoices: { id: string; cents: number }[]): Promise<void> {
  // InvoiceBilling depends on an AsyncService, so DI.resolve answers a promise
  const billing = await DI.resolve(InvoiceBilling);
  for (const invoice of invoices) {
    await billing.charge(tenant, invoice.id, invoice.cents);
  }
}
```

4. Run the job twice. The second run charges nothing: every `charge()` answers `{ replayed: true }` with the receipt of the first run.

## How it works

| Call | What happens |
| --- | --- |
| First call with a key | Claims the key, runs the function, stores `toReply(value)` for `ttl`, answers `{ replayed: false, value }` |
| Repeat after it completed, within `ttl` | Answers `{ replayed: true, value: fromReply(stored) }`; the function does not run |
| Repeat while the first call still runs | Throws `IdempotencyInFlight`; its `retryAfterMs` is the time left on the first call's lease |
| The function threw | The key is released and the error rethrown; the next call runs the function again |
| `toReply` answered `undefined` | The key is released and the value returned; nothing is stored |
| Repeat after `ttl` | The key is free again; the function runs |

The store keeps the sha256 of `[namespace, principal, key, ...parts]`, never your key itself, so the key can be any string. A claim is a lease of `idempotency.lease` (default `30s`), renewed while the function runs; see [Guard a long operation with its lease](03-guard-a-long-operation.md). Every rule: [`@spinajs/idempotency`](../README.md).

## Variations

- **Do not keep a failure.** Answer `undefined` from `toReply` for a result that a retry should redo, such as a declined card: `toReply: (r) => (r.status === 'declined' ? undefined : { kind: 'receipt', body: r })`.
- **Scope by user.** For a call made on behalf of a `@spinajs/principal` principal, set `principal: idempotencyPrincipal(principal)`. A restricted credential of a user (a scoped token, a delegation, an impersonation) then never shares stored replies with the user's full session.
- **Check without running.** `peek(scope, key)` answers `{ state: 'done', reply }` for a completed key, `{ state: 'running', leaseUntil }` for a held one, and `undefined` for a free or expired one. A status page can show whether an invoice was charged without claiming it.
- **Refuse a different request under the same key.** Pass `fingerprint: fingerprintOf(...)`; see [Process each webhook delivery once](02-process-each-webhook-once.md).

## Pitfalls

- **The function runs at least once.** If the process dies after the charge and before the receipt is stored, the key frees itself when its lease ends and the next call charges again. Send the same key to a provider that deduplicates on its own key, or keep database-only work in one transaction with the claim: [Roll the claim back with the work it guards](04-claim-inside-a-transaction.md).
- **One namespace per operation.** Two operations that share a namespace and a key replay each other's replies.
- **The reply goes through JSON.** A `Date` comes back as a string and `undefined` properties are dropped. Store plain data, as the receipt does with `chargedAt`, and rebuild objects in `fromReply`.
- **Catch `IdempotencyInFlight` where repeats can overlap.** Two workers that pick up the same invoice at once get one charge and one `IdempotencyInFlight`; retry after `retryAfterMs` to read the receipt.

## See also

- [`@spinajs/idempotency`](../README.md)
- [Process each webhook delivery once](02-process-each-webhook-once.md)
- [Handle each event once](../../queue/recipes/06-handle-each-event-once.md): the queue's event deduplication runs on this service
