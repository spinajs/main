# Control who reads and changes settings

Settings often hold secrets: API keys, SMTP passwords, payment credentials. `@spinajs/configuration-http` guards every route with two permissions that carry field sets, so you can give a role full access, a view without values, or the right to change one field only, and freeze a group of settings with one policy.

## When to use

- Operations staff tune settings, but support staff may only see which settings exist.
- A release manager flips feature flags and must not touch their defaults.
- Payment settings must stay read-only for everyone during a freeze or an audit.

## What you need

- Packages: `@spinajs/configuration-http`, `@spinajs/authz` with the RBAC model (`@spinajs/authz-rbac`), and the ABAC model (`@spinajs/authz-abac`) for the policy in step 3.
- Exposed settings, as in [Let admins change settings at runtime over HTTP](01-let-admins-change-settings.md).

## Steps

1. Know what the package ships. Its config declares `configuration:read` (`fields`, `list`), `configuration:update` (`fields`) and `configuration:manage` (needed to change `Default` or `Watch`), the non-assignable role `admin.configuration` holding all three, and adds that role to `admin` through `extends`. No other role gets access.
2. Add your roles in the app config. A role that extends `admin.configuration` gets full access. A grant with a `fields` set limits what the role reads (`fields.read`) or writes (`fields.write`).
3. Add an ABAC deny policy for a group that must not change. It is decided on the loaded row, so `resource.Group` is available.

```ts sample
export default {
  authz: {
    rbac: {
      roles: {
        // full access, like admin
        ops: { extends: ['admin.configuration'] },

        // sees which settings exist and what they are for, never the values
        support: {
          grants: [
            { permission: 'configuration:read', fields: { read: ['Id', 'Slug', 'Group', 'Type', 'Label', 'Description'] } },
          ],
        },

        // may write Value and Watch, not Default; Watch needs configuration:manage
        'release.manager': {
          grants: ['configuration:read', { permission: 'configuration:update', fields: { write: ['Value', 'Watch'] } }, 'configuration:manage'],
        },
      },
    },
    abac: {
      policies: [
        {
          id: 'payments-config-frozen',
          effect: 'deny',
          permissions: ['configuration:update'],
          resourceTypes: ['configuration'],
          when: { attr: 'resource.Group', eq: 'payments' },
          reason: 'config_frozen',
        },
      ],
    },
  },
};
```

4. Check the result with each role:

| Caller | `GET /configuration` | `PATCH /configuration/reports.pageSize` | `PATCH /configuration/payments.provider` |
| --- | --- | --- | --- |
| No principal | `401` | `401` | `401` |
| A role without configuration grants | `403` | `403` | `403` |
| `support` | `200`, entries with the six listed fields only | `403` | `403` |
| `release.manager` | `200`, full entries | `200`; a `Default` in the body is stripped | `404` (the policy refuses the row) |
| `ops`, `admin` | `200`, full entries | `200` | `404` (the policy refuses the row) |

## How it works

- **Route check.** Each route carries `@Access('configuration:read' | 'configuration:update', { fields: 'filter' })`: `401` without a principal, `403` without the permission.
- **Row check.** The list runs `.accessible('configuration:read')`. A single entry is loaded as `SYSTEM`, then checked with `can(caller, permission, { type: 'configuration', id }, entry)` of the root `AuthzService`. `PATCH` checks both `configuration:read` and `configuration:update`, because the response carries the entry. A refused row answers `404`, the same as a missing one, so slugs cannot be probed. A body that still has `Default` or `Watch` after the field filter also needs `configuration:manage` on the row, and answers `403` without it.
- **Fields.** `fields: 'filter'` keeps only the decision's `fields.read` in the response, and strips body fields outside `fields.write`, or answers `400` when `authz.fields.write.mode` is `reject`.
- **Resource registration.** `ConfigurationHttpBootstrapper` registers `DbConfig` as the `configuration` access resource at boot, which is what makes `.accessible()` and the row checks work.

Details and the full configuration are on [Access control](../04-access-control.md); field filtering is explained in [Field filters](../../authz-http/06-field-filters.md).

## Variations

- **Read settings for a principal in your own code.** Do what the controller does: load as `SYSTEM`, then check the row. Filter by `SHARED_SCOPE`, the rows the API serves.

```ts sample
import { SYSTEM, authz } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { DbConfig, SHARED_SCOPE } from '@spinajs/configuration-db-source';

export async function readSettingFor(caller: Principal, slug: string): Promise<DbConfig | null> {
  const service = authz();
  const entry = await service.runAs(SYSTEM, 'settings-report:load', async () =>
    DbConfig.where('Slug', slug).where('Scope', SHARED_SCOPE).first(),
  );
  if (!entry) return null;

  const allowed = await service.can(caller, 'configuration:read', { type: 'configuration', id: String(entry.Id) }, entry);
  return allowed ? entry : null;
}
```

- **List what a principal may read.** `DbConfig.where('Group', 'mail').accessible('configuration:read')` returns the rows the current caller may read. A plain multi-row select on `DbConfig` is refused by the ORM guard, because `DbConfig` is an access resource.
- **Refuse unwritable fields loudly.** Set `authz.fields.write.mode` to `reject`: the `release.manager` gets `400` for a body with `Default` instead of a silent strip.

## Pitfalls

- **Update without read is a `404`.** A role granted only `configuration:update` cannot `PATCH`: the route needs `configuration:read` on the row too.
- **`Default` and `Watch` need `configuration:manage`.** A role with `configuration:update` but without `configuration:manage` gets `403` for a body that sends either, and nothing is written; `Value` alone still works.
- **A row condition on the read grant can break the list.** When the authorization model cannot turn the condition into a list plan, `GET /configuration` answers `403`. Keep row-level rules on `configuration:update`, or test the list with that role.
- **Your own upload route has no check of its own.** `ConfigFileUploads.commit` writes whatever entry it is given. Guard the route with `@Access('configuration:update')` and check the row, as in [Let admins upload a file as a setting](03-upload-a-file-setting.md).
- **Do not remove `ConfigurationHttpBootstrapper`.** Without it `DbConfig` is not an access resource and the db-source watch poll does not run as `SYSTEM`.

## See also

- [Access control](../04-access-control.md)
- [Configuration API](../01-configuration-api.md)
- [Field filters](../../authz-http/06-field-filters.md)
- [RBAC model](../../authz-rbac/README.md)
- [ABAC model](../../authz-abac/README.md)
- [Running under authz](../../configuration-db-source/06-running-under-authz.md)
