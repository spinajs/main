# Authorize objects that live outside your database

Tickets in a helpdesk API, files in object storage, branches in a git server: the engine can check them like rows once it knows what they are and where they sit. A `ResourceAdapter` tells it the object's ref, its ancestors and the relations that hold on it. Roles granted on a parent then apply to everything below it, and conditions can read the object's fields.

## When to use

- Your resources come from an external API or a store the ORM does not manage.
- A role given on a container (an org, a queue, a project) must cover the objects inside it.
- A grant depends on how the caller relates to the object: requester, assignee, uploader.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/di`, and a model that grants: `@spinajs/authz-rbac` here.
- For ORM models you do not need this: `@AccessResource` in `@spinajs/authz-orm` is the adapter ([Access resources](../../authz-orm/04-access-resources.md)).

## Steps

1. Declare the permissions and the roles. A support agent assigned at an org or a queue may do anything with its tickets; any user may read and comment on tickets they requested.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: { 'ticket:read': {}, 'ticket:comment': {}, 'ticket:close': {} },
    models: ['RbacModel'],
    rbac: {
      roles: {
        'support.agent': { scopeTypes: ['org', 'queue'], grants: ['ticket:*'] },
        requester: { grants: [{ permission: 'ticket:read', relation: 'requester' }, { permission: 'ticket:comment', relation: 'requester' }] },
      },
    },
  },
};
```

2. Write the adapter: `accepts` recognises your objects, `refOf` names them, `ancestors` returns the whole path up to `GLOBAL`, `load` fetches an object by ref, and `relations` brings the resolvers your grants name.
3. Register it before the domain boots.
4. Give the roles: `support.agent` to staff at `org:<id>` or `queue:<id>`, `requester` once to the wildcard subject `user:*` at `$global` ([Subjects](../../authz-rbac/04-assigning-roles.md#subjects)).
5. Check with the object itself; the engine finds its ref through the adapter and evaluates relations against it.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { GLOBAL, RelationResolver, ResourceAdapter, authz } from '@spinajs/authz';
import type { Principal, ResourceRef } from '@spinajs/authz';

export interface Ticket {
  readonly kind: 'ticket';
  readonly id: string;
  readonly queueId: string;
  readonly orgId: string;
  readonly requesterId: string;
  readonly priority: 'normal' | 'urgent';
}

/** The helpdesk API client; register your implementation under this class. */
export abstract class HelpdeskClient {
  abstract ticket(id: string): Promise<Ticket | null>;
}

class TicketRequester extends RelationResolver {
  readonly type = 'ticket';
  readonly relation = 'requester';

  holds(principal: Principal, _ref: ResourceRef, subject?: unknown): boolean {
    return principal.type === 'user' && (subject as Ticket | undefined)?.requesterId === principal.id;
  }
}

@Injectable(ResourceAdapter)
export class TicketAdapter extends ResourceAdapter<Ticket> {
  readonly kind = 'helpdesk';
  readonly types = ['ticket'];

  @Autoinject()
  protected Helpdesk: HelpdeskClient;

  accepts(target: unknown): target is Ticket {
    return typeof target === 'object' && target !== null && (target as { kind?: unknown }).kind === 'ticket';
  }

  refOf(ticket: Ticket): ResourceRef {
    return { type: 'ticket', id: ticket.id };
  }

  async ancestors(ref: ResourceRef): Promise<readonly ResourceRef[] | null> {
    const ticket = ref.id ? await this.Helpdesk.ticket(ref.id) : null;
    return ticket ? [ref, { type: 'queue', id: ticket.queueId }, { type: 'org', id: ticket.orgId }, GLOBAL] : null;
  }

  async load(ref: ResourceRef): Promise<Ticket | null> {
    return ref.id ? this.Helpdesk.ticket(ref.id) : null;
  }

  relations(): readonly RelationResolver[] {
    return [new TicketRequester()];
  }
}

export async function closeTicket(ticket: Ticket): Promise<void> {
  await authz().assert(authz().current(), 'ticket:close', ticket);
  // ... call the helpdesk API
}

export async function readTicket(ticket: Ticket): Promise<Ticket> {
  await authz().assert(authz().current(), 'ticket:read', ticket);
  return ticket;
}
```

## How it works

1. `assert(me, 'ticket:close', ticket)` hands the object to each `ResourceAdapter`; the first whose `accepts()` is true gives the ref, and the object becomes the subject of the check.
2. The engine asks the adapter of the type for `ancestors(ref)`: `[ticket, queue, org, GLOBAL]`. RBAC looks for assignments on every node of that path, so `support.agent` at `org:3` covers every ticket of org 3. `null` denies `unknown_resource`.
3. The `requester` grant votes "allowed if the relation holds". The engine asks the `RelationResolver` registered for `(ticket, requester)` with the subject, and the answer becomes a plain yes or no.
4. A route that checks a ref without the object (`@Access` with `fromParam`) gets the row from `load()`. `checkAll` uses `loadMany()` and `ancestorsMany()` when the adapter has them.
5. At boot the host indexes adapters by type (one per type) and collects the resolvers from `relations()`. A grant naming a relation with no resolver fails the boot.

Once read, a node's ancestors are kept for the rest of the request, so later checks of the same ticket do not call `ancestors()` again. Details: [Resource adapters and resolvers](../09-adapters-and-resolvers.md).

## Variations

- **Conditions on the object.** An ABAC policy can read its fields as `resource.*`: `{ id: 'urgent-close-needs-lead', effect: 'deny', permissions: ['ticket:close'], when: { all: [{ attr: 'resource.priority', eq: 'urgent' }, { not: { attr: 'principal.attributes.lead', eq: true } }] } }` in `authz.abac.policies`. See [Conditions](../07-conditions.md) and [Policies](../../authz-abac/02-policies.md).
- **Nodes without objects.** A `ScopeResolver` places refs of a type in the tree from the id alone (`branch:42/main` under `project:42`), and its `attributes()` can decide `resource.*` conditions without a row. See [`ScopeResolver`](../09-adapters-and-resolvers.md#scoperesolver-custom-implementation).
- **Settings on a container.** Declare `authz.scopes.attributes.org` and conditions read `scope.org.*` of the nearest org ancestor; values come from the adapter's `scopeAttributes(ref)` and the `ScopeAttributeStore` ([Scope attributes](../09-adapters-and-resolvers.md#scope-attributes)).
- **A function of your own in conditions.** Extend `KleeneConditionFunction` and register it as `ConditionFunction`; policies then call `{ fn: 'weekday.in', args: { days: ['sat', 'sun'] } }` ([Conditions](../07-conditions.md#conditionfunction-custom-implementation)).
- **Fail early when a piece is missing.** An `AuthzContributor` declares the permissions and relations your module checks, so boot fails instead of a check ([Contributors](../09-adapters-and-resolvers.md#contributors)).

## Pitfalls

- **Return the whole path.** The engine never asks a parent for its own ancestors; a path that stops at the queue loses the org's assignments.
- **One adapter per type.** Two adapters that claim `ticket` fail the boot.
- **Register before boot.** An adapter or resolver registered after the domain booted is not seen.
- **`ancestors()` that throws or exceeds `authz.engine.modelTimeoutMs`** fails the check; it is not a denial. Keep the call cheap, or cache tickets in your client.
- **Without `load()`**, `@Access` denies a conditional allow on the type with `unknown_resource`, because it has no row to settle the relation.

## See also

- [Resource adapters and resolvers](../09-adapters-and-resolvers.md)
- [Column relations](../12-column-relations.md)
- [Decide on the row and filter its fields](02-decide-on-the-row.md)
- [Adapter conformance](../../authz-testing/07-adapter-conformance.md) in authz-testing
