# React to account changes in other services

Every account action emits a queue event: `UserCreated`, `UserBanned`, `UserDeleted`, `UserLogged` and more. Route the ones you need to a real broker and consume them in another service, or in a worker of the same app.

## When to use

- A CRM, billing or helpdesk service must follow accounts: create a contact, close tickets of deleted users.
- Security tooling wants bans, failed logins and impersonations as they happen.
- Your own domain events about a user ("plan upgraded") should travel the same way.

Use an [`after` hook](05-add-rules-to-account-actions.md) instead when the reaction must run in the same process, right after the action.

## What you need

- Packages: `@spinajs/users`, `@spinajs/queue` and a queue transport (for example `@spinajs/queue-stomp-transport`).
- A connection in `queue.connections`. users routes most of its events to `rbac-user-empty-queue`, a `BlackHoleQueueClient` that drops them, so nothing leaves the process until you route them.

## Steps

1. Route the events you consume to your connection and channel.

```ts
// config/queue.ts
export default {
  queue: {
    routing: {
      UserCreated: { connection: 'events', channel: '/topic/accounts' },
      UserBanned: { connection: 'events', channel: '/topic/accounts' },
      UserDeleted: { connection: 'events', channel: '/topic/accounts' },
      UserPlanUpgraded: { connection: 'events', channel: '/topic/accounts' },
    },
  },
};
```

2. In the consuming service, subscribe with `QueueService.consume()`. Key everything on `UserUUID`, never on a numeric id.
3. For your own event, extend `UserEvent` with `@Event()`. Its constructor arguments must be optional: the consumer builds the event with no arguments, then fills it from the payload.
4. Emit it with `ev(new EventClass(user, ...args))` of `@spinajs/queue`, the same way the actions emit theirs.

```ts sample
import { DI } from '@spinajs/di';
import { Event, QueueService, ev } from '@spinajs/queue';
import { UserCreated, UserDeleted, UserEvent, getUser } from '@spinajs/users';
import type { User } from '@spinajs/users';

interface Crm {
  upsertContact(contact: { externalId: string; email: string; name: string; roles: string[] }): Promise<void>;
  archiveContact(externalId: string): Promise<void>;
  setPlan(externalId: string, plan: string): Promise<void>;
}

@Event()
export class UserPlanUpgraded extends UserEvent {
  public Plan: string;

  constructor(user?: User, plan?: string) {
    super(user);
    if (plan) {
      this.Plan = plan;
    }
  }
}

export async function upgradePlan(uuid: string, plan: string): Promise<User> {
  const user = await getUser(uuid);
  // ... charge and store the plan, then announce it
  await ev(new UserPlanUpgraded(user, plan));
  return user;
}

export async function startCrmSync(crm: Crm): Promise<void> {
  const queue = (await DI.resolve(QueueService)) as QueueService;

  await queue.consume<UserCreated>(UserCreated, async (e) => crm.upsertContact({ externalId: e.UserUUID, email: e.Email, name: e.Login, roles: e.Role }), 'crm-sync');
  await queue.consume<UserDeleted>(UserDeleted, async (e) => crm.archiveContact(e.UserUUID), 'crm-sync');
  await queue.consume<UserPlanUpgraded>(UserPlanUpgraded, async (e) => crm.setPlan(e.UserUUID, e.Plan), 'crm-sync');
}
```

## How it works

1. An action builds the event from the `User` row; `UserEvent` copies `Uuid` into `UserUUID`, subclasses copy more (`UserCreated` adds `Email`, `Login`, `Role`, `IsActive` and others).
2. `ev()` hands it to `QueueService`, which sends it to the connection and channel `queue.routing.<EventName>` names, or to `queue.default` when there is no route.
3. On the consumer side, `consume()` subscribes on the same route, builds each message with `DI.resolve(EventClass)` and hydrates it from the payload.

```mermaid
sequenceDiagram
  participant A as deleteUser()
  participant Q as QueueService
  participant B as broker /topic/accounts
  participant C as CRM sync worker
  A->>Q: emit(new UserDeleted(user))
  Q->>B: queue.routing.UserDeleted
  B->>C: message
  C->>C: crm.archiveContact(UserUUID)
```

The full list of events, who emits them and their shipped routes is in [User events](../06-user-events.md#events).

## Variations

- **Login and password events.** `UserLogged`, `UserLoginFailed`, `UserPasswordChanged`, `UserPasswordExpired` and the impersonation events come from authn through `QueueAuthnEventListener`: [Authentication event listeners](../08-authn-event-sinks.md).
- **Retry a failed handler.** Route options such as `onEventFailure: 'retry'` and `maxRetries` apply to user events too: [Connections and routing](../../queue/02-connections-and-routing.md).
- **Metadata changes.** `UserMetadataChange` carries the changed `{ key, value }` list; it is emitted by `setUserMeta()` and `ban()`.

## Pitfalls

- **Unrouted events go to `queue.default`; routed ones to a black hole.** Check `queue.routing` before you wonder why a consumer gets nothing.
- **`UserCreated.Metadata` is always empty.** Metadata may hold credentials that must not ride a queue payload; read what you need through `getUser()` in the consumer.
- **A constructor that dereferences its arguments breaks delivery.** `new UserPlanUpgraded()` with no arguments must not throw.
- **An event is a notification, not an audit record.** Use `@spinajs/audit-authn` for an audit trail of logins.

## See also

- [User events](../06-user-events.md)
- [Events and jobs](../../queue/01-events-and-jobs.md)
- [Connections and routing](../../queue/02-connections-and-routing.md)
- [Add your own rules to account actions](05-add-rules-to-account-actions.md)
