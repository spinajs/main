# Cache a per-user result that access changes drop

A value built from several permission checks (a navigation menu, the list of actions a user may take) is worth caching, but it must not survive a revoked role. Cache it with `@spinajs/cache` under the decision tags that `MessageBusChangeBus` sends, and key it by the principal, so a change of the user's access drops it on every process and no user ever reads another user's value.

## When to use

- A page or API response runs the same set of checks for the same user on every request.
- The result must change as soon as an admin changes the user's roles, not after a fixed TTL.
- The app already uses `MessageBusChangeBus` ([Drop cached decisions on every process when access changes](01-drop-cached-decisions-on-every-process.md)).

## What you need

- Packages: `@spinajs/authz-cache`, `@spinajs/authz`, `@spinajs/cache`
- `authz.bus.service: 'MessageBusChangeBus'`. Only this bus sends the decision tags to the caches: with any other `ChangeBus` the cached value is never dropped by a change.

## Steps

1. Build the tags. A change of domain `d` also concerns its child domains, and a change without a domain concerns every domain, but each sends only its own `authz:<domain>:` tags. So tag the value with `authzDecisionTag(L, t)` for every `L` of `AuthzDomains.lineage(domain)` and for `undefined`, and for every decision tag `t` that a change of this user's answers can map to:
   - `*`: any change the decision cache does not index (an RBAC rule, a role set, an ABAC policy) maps to it;
   - `subject:<type:id>` and `subject:<type>:*`: assignments to this user, or to every principal of its type;
   - `scope:*`: any change of a resource's scope data;
   - `model:<name>` for each model of the domain.
2. Cache only principals whose answer is fully described by the key. A token with a ceiling, an agent acting for a user or a link bearer gets other answers than the plain user with the same id.
3. Key the value by domain and principal. Tags decide when a value dies; only the key keeps users apart.
4. Read with `lookup`, compute on a miss, and `fill` only when no decision rests on an expiring grant.

```ts sample
import { AuthzDomains, authz, principalKey } from '@spinajs/authz';
import type { Permission, Principal } from '@spinajs/authz';
import { authzDecisionTag } from '@spinajs/authz-cache';
import { cache } from '@spinajs/cache';
import { DI } from '@spinajs/di';

const MENU: readonly { readonly item: string; readonly permission: Permission }[] = [
  { item: 'invoices', permission: 'invoice:read' },
  { item: 'reports', permission: 'report:read' },
  { item: 'users', permission: 'users:manage' },
];

/** Tags of every change that can alter the answers of `principal` in `domain`. */
async function decisionTags(domain: string, principal: Principal): Promise<string[]> {
  const domains = await DI.resolve(AuthzDomains);
  const tags = [
    '*',
    'scope:*',
    `subject:${principalKey(principal)}`,
    `subject:${principalKey({ type: principal.type, id: '*' })}`,
    ...authz(domain)
      .models()
      .map((model) => `model:${model.name}`),
  ];
  return [...domains.lineage(domain), undefined].flatMap((owner) => tags.map((tag) => authzDecisionTag(owner, tag)));
}

function cacheable(principal: Principal): boolean {
  return principal.type === 'user' && principal.authenticated && !principal.ceiling && !principal.onBehalfOf && !principal.companions?.length;
}

async function visibleItems(domain: string, principal: Principal): Promise<{ items: string[]; expiring: boolean }> {
  const decisions = await authz(domain).checkMany(
    principal,
    MENU.map((entry) => entry.permission),
  );
  return {
    items: MENU.filter((entry) => decisions.get(entry.permission)?.allowed === true).map((entry) => entry.item),
    expiring: [...decisions.values()].some((decision) => decision.validUntil !== undefined),
  };
}

export async function menuFor(principal: Principal, domain = 'root'): Promise<string[]> {
  if (!cacheable(principal)) return (await visibleItems(domain, principal)).items;

  const key = `menu:${domain}:${principalKey(principal)}:${principal.authn?.assurance ?? 'none'}`;
  const found = await cache().lookup<string[]>(key, { ttl: '10m', tags: await decisionTags(domain, principal) });
  if (found.hit) return found.value;

  const { items, expiring } = await visibleItems(domain, principal);
  // A grant that expires publishes no change, so nothing would drop a value built on it.
  if (!expiring) await found.fill(items);
  return items;
}
```

## How it works

```mermaid
sequenceDiagram
  participant Req as Request (process B)
  participant Cache as cache()
  participant Admin as AuthzAdmin (process A)
  participant Bus as MessageBusChangeBus
  Req->>Cache: lookup(menu key, decision tags) reads tag versions
  Req->>Req: checkMany, then fill under those versions
  Admin->>Bus: publish(change for subject:user:42)
  Bus->>Cache: drop authz:root:subject:user:42 on every process
  Req->>Cache: next lookup finds a moved version, a miss
```

- `MessageBusChangeBus.publish` turns each change tag into the decision tags of `invalidationTags` (`subject:`, `link:`, `model:` and `scope:` pass, `scope:<type:id>` adds `scope:*`, any other tag becomes `*`) and publishes `authz:<domain>:<tag>` for each on the message bus. The caches of this process and of every other one drop the values that carry it. A change without a domain sends `authz:*:<tag>`.
- `lookup` reads the versions of the tags before you compute, and `fill` stores the value under those versions. A change that lands while `checkMany` runs leaves the stored value invalid at once ([Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md#how-it-works)).
- The tags mirror what a decision of the domain's own cache carries, so a change that drops a cached decision of this user also drops the value. The tag rules are in [Caching and change propagation](../../authz/06-caching-and-change-propagation.md#storing).

## Variations

- **A value about one resource.** For a value that depends on checks of one project, the narrow `scope:project:<id>` tag is enough instead of `scope:*`, plus a `scope:` tag for each ancestor the checks walk through.
- **`wrap` when nothing expires.** When your model never sets `validUntil` (no expiring assignments), `cache().wrap(key, { ttl, tags }, compute)` does the lookup and the fill in one call.
- **Your own tags, too.** Add your own data tags next to the decision tags (for example `rowTag('project', id)`); the value then dies on either kind of change.

## Pitfalls

- **The key, not the tags, keeps users apart.** Tags are shared by every value that carries them. A key without `principalKey(principal)` hands one user's menu to the next user.
- **Everything the decision reads about the principal belongs in the key.** The engine's own key holds the ceiling, delegation, companions, attributes and authn facts. The sample refuses principals with a ceiling, delegation or companions and adds `authn.assurance`; when your conditions read `principal.attributes` or other `principal.authn` facts (MFA steps, tenant), add them to the key or do not cache.
- **Answers that read `env` must not be cached.** The engine itself refuses to cache a decision that read the time or the IP. Your value cannot see that: leave such permissions out of a cached result.
- **Some reloads send no tag.** An expiring grant, the ABAC policy store check and the RBAC role check reload a model without a change on the bus. A value built before them keeps the old answer until its `ttl` ends; keep the `ttl` short ([What a missed change costs](../README.md#what-a-missed-change-costs)).
- **Every domain in the lineage, plus `undefined`.** Tagging only the domain the check ran in misses changes made in `root` and changes without a domain.
- **An application in a child container needs its own cache.** `cache()` reads the root container, but the bus reaches the caches of the container that built it. Pass that container, `cache('default', container)`, or a revoked right leaves the value in place until its `ttl`.
- **Only `MessageBusChangeBus` sends these tags.** With `InProcessChangeBus` or `QueueChangeBus` the decision tags never change and the value lives until its `ttl`.

## See also

- [`@spinajs/authz-cache`](../README.md#services-and-extension-points)
- [Drop cached decisions on every process when access changes](01-drop-cached-decisions-on-every-process.md)
- [Cache an expensive computation](../../cache/recipes/01-cache-a-computation.md)
- [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md)
