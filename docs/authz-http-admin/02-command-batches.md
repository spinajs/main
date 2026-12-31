# Command batches

`POST /authz/commands` runs a list of `AuthzCommand`s through `AuthzAdmin.execute()` in one transaction. It is the only route for `assignment.revokeWhere`, `set.addMember`, `set.removeMember` and `scope.forget`, and the way to change several things all or nothing.

## How it works

1. `IsAuthenticated` refuses a request without a signed-in principal with `401`.
2. `AuthzAdminController.commands()` sets `Cache-Control: no-store` and `Pragma: no-cache` first, so every answer the route sends carries them.
3. `@AdminBatch()` checks the body. It must be an object (else `400 invalid_request`) holding only `commands`, `reason` (up to 512 characters), `idempotencyKey` (1 to 128) and `dryRun` (a boolean); `commands` must be a list of objects with a `kind` of 1 to 128 characters (`BATCH_ENVELOPE_SCHEMA`). Each command is then checked against the schema the `AuthzCommandSchemaRegistry` holds for its kind, read on every request, so a model registered late counts. A kind no `AuthzCommandSchemaSource` describes is refused. A failure answers `400 invalid_batch` with the `field` (`dryRun`, `commands.1.expiresAt`, `commands.0.kind`) and runs nothing.
4. `reason`, `idempotencyKey` and `dryRun` go into the `AuthzAdminOptions`.
5. `decodeCommands(body.commands)` turns each ISO 8601 `expiresAt` into a `Date` at the expiry paths of `assignment.grant`, `assignment.setExpiry`, `set.addMember`, `link.create`, `link.update`, `rule.put` (`rule.expiresAt`) and `policy.put` (`policy.expiresAt`). Every other value goes through as it came.
6. `AuthzAdmin.execute(principal, commands, options)` runs the batch. More than `authz.admin.maxBatch` (default `100`) commands answer `400 invalid_batch` with `{ error }`.
7. The route answers `{ results }`: `200` when every command succeeded, else the status of the failed command.

## Request

```json
{
  "commands": [
    { "kind": "set.addMember", "set": { "role": "group.member", "scope": { "type": "group", "id": "g1" } }, "member": { "type": "user", "id": "42" } },
    { "kind": "assignment.setExpiry", "id": "a-17", "expiresAt": "2027-01-01T00:00:00Z" }
  ],
  "reason": "onboarding",
  "idempotencyKey": "req-123",
  "dryRun": false
}
```

| Key | Type | Required | Meaning |
| --- | --- | --- | --- |
| `commands` | `AuthzCommand[]` | yes | The commands, run in order. Dates are ISO 8601 strings. |
| `reason` | `string` | no | Goes to the audit entry of each command. |
| `idempotencyKey` | `string` | no | A retried batch with the same key answers the first result. |
| `dryRun` | `boolean` | no | Validate, check permissions and guard, then roll back. |

The command kinds and their fields are those of `AuthzCommand`: the core's, authz-rbac's, authz-abac's and any a model of your own declares. A kind without a registered schema is refused with `400 invalid_batch`; a kind that has one but no handler answers `404 not_found`. `COMMAND_KINDS` lists the 19 built-in kinds and `commandSchemas` holds a JSON schema for each. See [AuthzAdmin](../authz/10-authz-admin.md) for what each command does.

## Answer

| Status | Body |
| --- | --- |
| `200` | `{ results }`, one `{ ok: true, kind, id?, token?, affected }` per command. |
| `400`, `403`, `404`, `409`, `500` | `{ results }`: the commands before the failure as `{ ok: true, affected: 0 }`, then the failed one as `{ ok: false, kind, error }`. Commands after it are not listed. |
| `400` | `{ error }` for `invalid_request` (body not an object) and `invalid_batch` (a command or an option that breaks its schema, an unknown kind or key, a batch too large). |
| `401` | `IsAuthenticated` refused the request. |

## Important behaviour

- **All or nothing.** One command failing rolls back the batch; no change, event or audit entry is published.
- **The guard sees earlier commands.** It runs before each command inside the transaction, so a transfer grants the new owner first and revokes the old one after, in one batch.
- **Link tokens.** The result of a `link.create` carries the link `token`, shown only in this answer. A dry run or a replayed batch answers without it.
- **No-store on every answer of the route.** Including refusals and errors. The `401` of `IsAuthenticated`, the `429` of the rate limit and the `400` for a body that is not valid JSON come before the route: they hold no token and do not carry it.
- **An empty list** answers `200 { results: [] }`.

## Best practices

- Put the steps of one user action in one batch, not in several requests: a failure then leaves nothing half done.
- Put the id of the user's action in the `idempotencyKey`, not only the values: the same change can be right twice.
- To ask which roles the caller may grant, send one dry run per role: a batch stops at its first failure, so a batch of several grants reports only the first refused one.

## Examples

### Hand team ownership over in one batch

```ts sample
export async function transferOwnership(baseUrl: string, bearer: string, teamId: string, from: string, to: string, actionId: string): Promise<void> {
  const team = { type: 'team', id: teamId };
  const res = await fetch(`${baseUrl}/authz/commands`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      commands: [
        { kind: 'assignment.grant', subject: { type: 'user', id: to }, role: 'team.owner', scope: team },
        { kind: 'assignment.revokeWhere', scope: team, subject: { type: 'user', id: from }, role: 'team.owner' },
      ],
      reason: `ownership of team ${teamId} handed from ${from} to ${to}`,
      // The id of the user's click: a repeated request sends the same one, a new transfer a new one.
      idempotencyKey: actionId,
    }),
  });

  if (res.status !== 200) {
    const body = (await res.json()) as { results?: { ok: boolean; error?: { code: string } }[]; error?: { code: string } };
    throw new Error(`transfer refused: ${body.results?.find((r) => !r.ok)?.error?.code ?? body.error?.code}`);
  }
}
```

## Related

- [Admin routes](01-admin-routes.md): protection, encodings and status codes shared by all routes.
- [AuthzAdmin](../authz/10-authz-admin.md): the commands, the guard and idempotency.
- [Share links](04-share-links.md): `link.create` and its token.
