# Store your own data on a user

Keep application facts about a user (a plan, a seat count, a CRM id) in user metadata, without a migration. Values keep their type, can be queried, can be hidden from API answers, and every write emits an event.

## When to use

- A few per-user settings or facts that do not justify a column.
- Data that differs between users: some have a CRM id, most do not.
- Values that a later query must filter on ("all users on the team plan").

For data every user has and you sort or join on, add a column instead: [Add columns and query scopes to the user model](04-add-columns-to-the-user-model.md).

## What you need

- Packages: `@spinajs/users`
- The `users_metadata` table, created by the shipped migration `RBACInitial_2022_06_28_01_13_00`.

## Steps

1. Pick keys under your own prefix (`billing:`, `crm:`). Keys under the [reserved prefixes](../01-user-model.md#reserved-keys-logins-and-markers) (`user:ban:`, `user:pwd:`, `2fa:` and others) are refused.
2. Write with `setUserMeta()`: one key and a value, or a list of `{ key, value }`. Load the user with `getUser()`, which populates `Metadata`.
3. Read with `getUserMeta()` (throws `MetadataNotFound` for a missing key) or `user.Metadata[key]`.
4. Filter users by a value with the `whereMetadata(key, value)` query scope. The value is compared as stored text.
5. Hide keys that must not reach clients by adding them to `UserMetadataBase._hiddenKeys` at bootstrap.

```ts sample
import { Bootstrapper, Injectable } from '@spinajs/di';
import { MetadataNotFound, UserMetadataBase, getUser, getUserMeta, setUserMeta, userModel } from '@spinajs/users';
import type { User } from '@spinajs/users';

const PLAN = 'billing:plan';
const SEATS = 'billing:seats';
const CRM_ID = 'crm:contact_id';

@Injectable(Bootstrapper)
export class HideCrmId extends Bootstrapper {
  public bootstrap(): void {
    UserMetadataBase._hiddenKeys = [...new Set([...UserMetadataBase._hiddenKeys, CRM_ID])];
  }
}

export async function moveToTeamPlan(uuid: string, seats: number, crmId: string): Promise<void> {
  const user = await getUser(uuid);
  await setUserMeta(user, [
    { key: PLAN, value: 'team' },
    { key: SEATS, value: seats },
    { key: CRM_ID, value: crmId },
  ]);
}

export async function planOf(uuid: string): Promise<{ plan: string; seats: number }> {
  const user = await getUser(uuid);
  try {
    return { plan: (await getUserMeta(user, PLAN)) as string, seats: (user.Metadata[SEATS] as number | undefined) ?? 1 };
  } catch (err) {
    if (err instanceof MetadataNotFound) {
      return { plan: 'free', seats: 1 };
    }
    throw err;
  }
}

export async function teamPlanContacts(): Promise<string[]> {
  const users = (await userModel().query().isActiveUser().whereMetadata(PLAN, 'team')) as User[];
  return users.map((u) => u.Email);
}
```

## How it works

- `Metadata` is a metadata relation over `users_metadata`: one row per key, with a `Type` column (`number`, `float`, `string`, `json`, `boolean`, `datetime`), so a number comes back as a number. See [Metadata models](../../orm/15-metadata-models.md).
- `setUserMeta()` refuses reserved keys and globs (`*`, `?`), runs the `users.metadata.set` [hooks](../04-action-hooks.md), writes the rows and emits `UserMetadataChange`.
- `toJSON()` and the HTTP layers drop every key under a reserved prefix and every key in `_hiddenKeys`. `RbacBootstrapper` adds the security keys to that list and keeps the ones you added.

See [User model and metadata](../01-user-model.md) for the keys users ships and the schema.

## Variations

- **Set metadata at creation.** `create({ Email, Login, Metadata: { 'billing:plan': 'trial' } })` writes it with the account.
- **One key at a time.** `setUserMeta(user, 'billing:plan', 'team')`.
- **Shipped keys for common facts.** `USER_COMMON_METADATA.USER_PHONE`, `USER_AVATAR` and `USER_NEWSLETTER_ENABLED` are yours to write.
- **Let users edit their own metadata over HTTP.** users-http mounts `/user/metadata` for the caller and `/user/:uuid/metadata` for administrators: [User metadata routes](../../users-http/04-user-metadata-routes.md).
- **Validate or rewrite metadata writes.** A `users.metadata.set` hook may refuse the write or change `meta`; see [Add your own rules to account actions](05-add-rules-to-account-actions.md).
- **Use metadata in authorization.** Copy a value onto the principal with a [principal attribute provider](08-put-user-data-on-the-principal.md).

## Pitfalls

- **Metadata must be loaded.** `setUserMeta()` and `getUserMeta()` throw `MetadataNotPopulated` on a user read without `populate('Metadata')`. `getUser()` populates it.
- **`whereMetadata()` compares text.** Pass `'true'` for a boolean and `'5'` for a number.
- **Metadata is not access-checked.** `UserMetadataBase` applies no authz check; your own routes decide who may read or write a key. users-http's metadata routes check `user.metadata:*`.
- **A hidden key is still on the model.** `_hiddenKeys` only filters `toJSON()`; code that reads `user.Metadata[key]` still sees it.

## See also

- [User model and metadata](../01-user-model.md)
- [User actions](../03-user-actions.md#helper-api)
- [Metadata service](../../users-http/05-metadata-service.md)
- [Add columns and query scopes to the user model](04-add-columns-to-the-user-model.md)
