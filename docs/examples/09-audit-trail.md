# Audit trail

Record who paid an invoice in a trail of its own, and read the payments one person made. Packages: `@spinajs/audit`, `@spinajs/audit-orm`.

## The code

```ts sample title="src/config/audit.ts"
export default {
  audit: {
    trails: {
      billing: { onFailure: 'reject', retentionDays: 3650 },
    },
  },
};
```

```ts sample title="src/services/payments.ts"
import { audit } from '@spinajs/audit';
import '@spinajs/audit-orm';

export async function markPaid(invoiceId: string, method: 'card' | 'transfer'): Promise<void> {
  // ...update the invoice, then:
  await audit().record(
    { kind: 'action', action: 'invoice.paid', subject: { type: 'invoice', id: invoiceId }, data: { method } },
    { trail: 'billing' },
  );
}

export async function paymentsBy(actor: string) {
  return audit().trail('billing').byActor(actor, { actions: ['invoice.paid'], order: 'desc', limit: 50 });
}
```

## What happens

1. `audit().record()` stamps the event: a UUID, the time, the actor (the principal of the request or of `runAs`), the trace id and the client address come from the context, not from the caller.
2. The `billing` trail sets `onFailure: 'reject'`: when the event cannot be written, `record()` rejects, so the caller can refuse the action instead of losing its record.
3. The `billing` events live in `audit_billing`. Events older than `retentionDays` (ten years here) are deleted by the daily `audit.retention` schedule once the app imports `@spinajs/audit-orm/scheduler` and runs the scheduler (see [Scheduled task](08-scheduled-task.md)).
4. `audit().trail('billing').byActor(actor, …)` reads that actor's `invoice.paid` events, newest first, at most 50.

## Next

- [`@spinajs/audit`](../audit/README.md): trails, sinks, masking and retention.
- [Trails and guarantees](../audit/01-trails-and-guarantees.md): every field of an event and what each `onFailure` mode promises.
- [Reading the trail](../audit/02-reading-the-trail.md): by subject, by actor, since a sequence number.
