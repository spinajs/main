# Row level security

A row level security policy makes the database itself decide which rows a role may read or write, whatever query it sends. You create policies and switch them on with the schema builder, in a migration. PostgreSQL and PGlite only: other drivers throw `NotSupported`.

## Policies

`createPolicy(name, table, cb)` hands the callback a `CreatePolicyQueryBuilder`. It is a where-builder: its conditions are the policy's `USING` clause, built with the same calls as a select's `where()`.

| Method | Effect |
| --- | --- |
| `for(command: PolicyCommand)` | `FOR <command>`; one of `'ALL'` (the default), `'SELECT'`, `'INSERT'`, `'UPDATE'`, `'DELETE'`. Any other value throws `InvalidArgument`. |
| `to(...roles)` | `TO <role>, ...`. Takes role names only and quotes them as identifiers. Without `to()` the policy applies to `PUBLIC`; `CURRENT_USER` and `SESSION_USER` cannot be written. |
| `restrictive()` / `permissive()` | `AS RESTRICTIVE` / `AS PERMISSIVE`; the last call wins. Without either no `AS` clause is written and the policy is permissive. A restrictive policy is ANDed with the others of its command, so no permissive policy can widen it. Restrictive policies alone grant no rows: a command needs at least one permissive policy that grants them, which the restrictive ones then narrow. |
| `where...()` | The `USING` clause. A sub-select correlates with the policy's table through `outer()`. |
| `withCheck(check)` | `WITH CHECK (true)` / `WITH CHECK (false)` for a boolean, or, for a function, `WITH CHECK (<conditions>)` built inside it like the `USING` clause (`this` is a where-builder of the policy's table). The last call wins. |

```ts
await connection.schema().createPolicy('documents_read', 'documents', (policy) => {
  policy
    .for('SELECT')
    .to('app_user')
    .whereExist(
      connection
        .select()
        .from('document_grants', 'authz_g')
        .whereColumn('document_id', '=', outer('id'))
        .whereIn('role', ['editor', 'viewer']),
    );
});
// CREATE POLICY "documents_read" ON "documents" FOR SELECT TO "app_user"
//   USING (EXISTS ( SELECT * FROM "document_grants" as "authz_g" WHERE "authz_g"."document_id" = "documents"."id" AND "authz_g"."role" IN ('editor','viewer') ))

await connection.schema().createPolicy('documents_insert', 'documents', (policy) => {
  policy.for('INSERT').withCheck(true);
});
// CREATE POLICY "documents_insert" ON "documents" FOR INSERT WITH CHECK (true)

// Next to permissive policies such as the two above, this one narrows them: a row outside the tenant is neither shown nor written.
await connection.schema().createPolicy('documents_tenant', 'documents', (policy) => {
  policy
    .restrictive()
    .for('ALL')
    .where('tenant_id', 't1')
    .withCheck(function () {
      this.where('tenant_id', 't1');
    });
});
// CREATE POLICY "documents_tenant" ON "documents" AS RESTRICTIVE FOR ALL USING ("tenant_id" = 't1') WITH CHECK ("tenant_id" = 't1')

await connection.schema().dropPolicy('documents_read', 'documents').ifExists();
// DROP POLICY IF EXISTS "documents_read" ON "documents"
```

- Values are written as literals, not bound: PostgreSQL stores the policy as text. The dialect's `LiteralQuoter` writes them, as for a view body.
- A list of more than 1000 strings or numbers, which PostgreSQL binds as one array, is written as one untyped array literal: `"role" = ANY('{"editor","viewer",...}')`. PostgreSQL takes its element type from the column, so it works against `uuid` and enum columns as the bound array does.
- A policy whose `USING` would be empty throws `InvalidArgument` unless its command is `INSERT`, because PostgreSQL skips a policy without an expression: a restrictive policy without `USING` restricts nothing, a permissive one grants nothing. That covers a policy without any where call and where calls that add no condition (`where(undefined)`, `whereAll(() => {})`, an empty group). An `INSERT` policy has no `USING` and is written with `WITH CHECK` only.
- A restrictive `INSERT` policy without `withCheck()` throws `InvalidArgument`: it has no `USING` to fall back to, so it would not narrow the rows the permissive policies let in. Restrictive `UPDATE` and `ALL` policies may leave out `WITH CHECK`, because PostgreSQL then checks written rows against their `USING`.
- `withCheck()` on a `SELECT` or `DELETE` policy, and any where call on an `INSERT` policy, throw `InvalidArgument` when the policy compiles (`toDB()`), so a migration fails when it is generated, not when PostgreSQL runs it. Put the conditions of an `INSERT` policy in `withCheck()`.
- `WITH CHECK` conditions that compile to nothing (an empty function, `where(undefined)`, an empty group) throw `InvalidArgument`; write `withCheck(true)` for a check that accepts every row. Their values are literals and their sub-selects correlate through `outer()`, as in `USING`.
- A `Kind` set to anything other than `'PERMISSIVE'` or `'RESTRICTIVE'`, or a `Command` set directly to a value outside the `for()` list, throws `InvalidArgument` when the policy compiles.
- PostgreSQL and PGlite only: every other driver throws `NotSupported` for both builders. Switch row level security itself with `rowSecurity(table)` (below).

## Switching row level security

`rowSecurity(table)` returns a `RowSecurityQueryBuilder`. A policy has no effect until row level security is enabled on its table, and the table owner bypasses it unless the table is forced.

| Method | Effect |
| --- | --- |
| `enable()` / `disable()` | `ENABLE` / `DISABLE ROW LEVEL SECURITY`; the last of the two calls wins. |
| `force()` / `noForce()` | `FORCE` / `NO FORCE ROW LEVEL SECURITY`: whether the table owner is subject to the policies too; the last of the two calls wins. |
| `whenNoPolicyLeft()` | Runs the statement only while no policy is left on the table, so policies another feature still keeps there stay enforced. Only with `disable()` / `noForce()`. |

```ts
await connection.schema().rowSecurity('documents').enable().force();
// ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY

await connection.schema().rowSecurity('documents').noForce().disable();
// ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY

await connection.schema().rowSecurity('documents').noForce().disable().whenNoPolicyLeft();
// DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = '"documents"'::regclass)
//   THEN ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY; END IF; END $$
```

- The switches go in one statement, always in the order `ENABLE`, `FORCE` / `NO FORCE`, `DISABLE`, whatever the order of the calls.
- A builder without any switch throws `InvalidArgument`, and so does `whenNoPolicyLeft()` next to `enable()` or `force()`.
- `whenNoPolicyLeft()` writes a `DO` block that reads the policy catalog and switches off in the same statement. It does not lock the table first: a policy another session creates between the read and the `ALTER TABLE` is not seen. When the table name holds `$$`, the block is quoted with the first `$do<n>$` tag the statement does not contain.
- Like the policy builders, it names the table without a schema: `.database()` with anything but the connection's database throws `NotSupported`.
- PostgreSQL and PGlite only; other drivers throw `NotSupported`.

## Related

- [Session settings](34-session-settings.md): send the current user or tenant to the database, so that a policy can compare with it.
- [Filtering](28-filtering.md#conditions-on-session-settings): the conditions that read a setting or a role, for `USING` and `WITH CHECK`.
- [Row security in `@spinajs/orm-postgres`](../orm-postgres/08-row-security-session-settings-and-locks.md): the SQL, and the roles policies do not stop.
- [`@spinajs/tenancy-orm`](../tenancy-orm/06-row-level-security.md): ready policies that keep tenants apart.
- [Schema builder](09-schema-builder.md): the other schema statements.
