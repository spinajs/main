# Authorize socket commands with permissions

Check an authz permission on each socket command, against the resource the payload names, and drop the fields the caller may not read. Add plain policies for rules outside authz, such as a network check. Clients hear `authz.changed` when their access changes.

## When to use

- Socket commands read or change rows that only some users may touch, the same rows your http routes guard with `@Access`.
- A caller may read a row but not every field of it.
- A room carries updates about one resource, and only callers who may read it should join.

## What you need

- Packages: `@spinajs/http-socket`, `@spinajs/authz` with a model such as `@spinajs/authz-rbac`, `@spinajs/http`, `@spinajs/exceptions`.
- The permissions declared in `authz.permissions` and granted by roles: see [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md).
- A principal on each connection ([Authenticate socket connections](02-authenticate-connections-and-close-revoked-ones.md)).
- Conditional grants ("the owner may read") need a `ResourceAdapter` that loads the row: `@spinajs/authz-orm` for ORM models, or [your own](../../authz/recipes/07-authorize-resources-outside-the-orm.md).

## Steps

1. Declare the permissions the socket commands check.

```ts
// src/config/authz.ts
export default {
  authz: {
    permissions: {
      'invoice:read': {},
      'invoice:approve': { description: 'Approve an invoice for payment' },
    },
  },
};
```

2. Write a plain policy for the rule that is not a permission. A policy gets an `ISocketPolicyRequest`: the payload as `body`, the handshake's headers, the client address as `ip`, and the connection.

```ts sample
import { Forbidden } from '@spinajs/exceptions';
import { BasePolicy } from '@spinajs/http';
import { cidrMatcher } from '@spinajs/util';
import type { ISocketPolicyRequest } from '@spinajs/http-socket';

const office = cidrMatcher(['10.20.0.0/16']);

export class OfficeNetwork extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: unknown): Promise<void> {
    const call = req as ISocketPolicyRequest;
    if (!office?.(call.ip)) {
      throw new Forbidden(`${call.originalUrl} is allowed only from the office network`);
    }
  }
}
```

3. Guard each command with `@SocketAccess`. `fromPayload('id', 'invoice')` turns `payload.id` into the resource `{ type: 'invoice', id }`; `fields: 'filter'` strips the fields the decision does not let the caller read; `also` adds policies that must pass too.

```ts sample
import { Autoinject } from '@spinajs/di';
import { BasePolicy } from '@spinajs/http';
import { BaseSocketController, Command, Connection, Payload, SocketAccess, SocketConnection, SocketController, SocketHub, fromPayload } from '@spinajs/http-socket';

// The policy of step 2.
declare const OfficeNetwork: new () => BasePolicy;

interface Invoice {
  id: string;
  number: string;
  total: number;
  status: 'open' | 'approved';
  supplierIban: string;
}

const invoices = new Map<string, Invoice>([['inv-1042', { id: 'inv-1042', number: 'FV/2026/1042', total: 1840, status: 'open', supplierIban: 'PL61109010140000071219812874' }]]);

const BY_ID = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1 } }, additionalProperties: false };

@SocketController('invoices')
export class InvoicesSocket extends BaseSocketController {
  @Autoinject()
  protected Hub: SocketHub;

  @Command('watch', { schema: BY_ID })
  @SocketAccess('invoice:read', { resource: fromPayload('id', 'invoice') })
  public async watch(@Payload() req: { id: string }, @Connection() conn: SocketConnection) {
    conn.join(`invoice:${req.id}`);
    return { id: req.id };
  }

  @Command('get', { schema: BY_ID })
  @SocketAccess('invoice:read', { resource: fromPayload('id', 'invoice'), fields: 'filter' })
  public async get(@Payload() req: { id: string }) {
    return invoices.get(req.id) ?? null;
  }

  @Command('approve', { schema: BY_ID })
  @SocketAccess('invoice:approve', { resource: fromPayload('id', 'invoice'), also: [OfficeNetwork] })
  public async approve(@Payload() req: { id: string }) {
    const invoice = invoices.get(req.id);
    if (invoice) {
      invoice.status = 'approved';
      this.Hub.to(`invoice:${req.id}`).emit('invoices.approved', { id: req.id });
    }
    return { id: req.id, status: invoice?.status ?? null };
  }
}
```

4. Resolve `SocketServer` before `http.start()`, so the authz boot checks see the socket permissions: a permission the domain does not declare then fails the domain's boot instead of answering `internal` at the first call.

5. On the client, read the refusal and refetch when access changes.

```ts sample
import { SocketClient, SocketException } from '@spinajs/http-socket-client';

export async function approveInvoice(client: SocketClient, id: string): Promise<boolean> {
  try {
    await client.command('invoices.approve', { id });
    return true;
  } catch (error) {
    if (error instanceof SocketException && error.code === 'forbidden') {
      console.warn('approval refused', error.details);
      return false;
    }
    throw error;
  }
}

export function refetchOnAccessChange(client: SocketClient, reload: (objects?: { type: string; id: string }[]) => void): void {
  client.on<{ objects?: { type: string; id: string }[] }>('authz.changed', ({ objects }) => reload(objects));
}
```

## How it works

1. `@SocketAccess` adds one policy group to the handler: `SocketAccessPolicy` AND the `also` policies. Several `@SocketPolicy` decorators on one place are alternatives (OR); the class scope and the handler scope must both pass.
2. `PoliciesStage` (order 600) runs http's own policy gate over the groups, after idempotency and ordering and before the payload arguments.
3. `SocketAccessPolicy` answers `unauthenticated` for a caller that is not authenticated, runs the extractor (a missing `id` answers `invalid_argument`) and calls `AuthzService.check()` for the permission on the resource. A conditional allow is checked again against the row the domain's `ResourceAdapter` loads.
4. A denial throws `AccessDenied`, answered `forbidden` with `permission`, `resource` and `reason` in `details`. An allow is stored in the call's `storage.AuthzDecision`, which the field filters read.
5. With `fields: 'filter'`, `AccessFieldsStage` (order 650) keeps only `decision.fields.read`, minus the domain's `fields.neverRead`, in the result or in each chunk of a stream.
6. When a grant changes, `SocketAccessPushTransport` pushes `authz.changed` to the `principal:<key>` rooms of the affected principals, on this instance.

Details: [Policies and `@SocketAccess`](../10-policies-and-access.md) and [Access change push](../11-access-change-push.md).

## Variations

- **Without authz.** Guard with `@SocketPolicy(MyPolicy, ...options)` alone: one decorator is one group (AND inside an array), several are alternatives. `@SocketPolicy('app.socket.adminPolicy')` reads the policy class name from configuration.
- **The resource from connection state.** A `SocketResourceExtractor` is any function `(call) => ResourceRef`; read `call.socketConnection.data` for a workspace the connection opened earlier ([Policies and `@SocketAccess`](../10-policies-and-access.md#socketresourceextractor-the-resource-from-connection-state)).
- **Per-row fields.** `fields: 'filter-rows'` keeps each row's own readable fields where `@spinajs/authz-orm` computed them.
- **Writable fields.** With `@spinajs/authz-http` loaded, the payload of a command with `@SocketAccess` loses the fields the caller may not write; `unfilteredInput: 'reason'` opts a command out.
- **Another domain or anonymous callers.** `domain: 'billing'` checks in another authz domain; `allowAnonymous: true` lets an unauthenticated caller reach the engine, for public resources.

## Pitfalls

- A command or event with no `@SocketAccess` or `@SocketPolicy` on it or its class is refused (`forbidden`, reason `no_policy`). `SocketHandlerRegistry.build()` logs a warning for each one at startup.
- `allowAnonymous` and `unfilteredInput` belong to the rule that carries them. A class rule's options do not reach a handler with its own `@SocketAccess`: repeat them there.
- Without `fields: 'filter'` nothing is stripped from a result, `neverRead` fields included.
- An extractor must return a `{ type, id }` ref or a loaded row, never an unloaded ORM instance: the engine would read its default field values as the row.
- An idempotent command replays a stored reply before the policies run: a resend gets the outcome of the run it repeats, even if a policy would refuse it now ([Idempotency before policies](../04-command-pipeline.md#idempotency-before-policies)).
- authn-http's `NoSession`, `FreshAuth`, `FreshMfa` and `PendingMfaEnrolment` read a session that socket calls do not carry. Do not attach them with `@SocketPolicy`.

## See also

- [Policies and `@SocketAccess`](../10-policies-and-access.md)
- [Access change push](../11-access-change-push.md)
- [Error mapping](../05-error-mapping.md)
- [authz recipes](../../authz/recipes/README.md)
- [Push live updates to the members of a room](01-push-live-updates-to-a-room.md)
