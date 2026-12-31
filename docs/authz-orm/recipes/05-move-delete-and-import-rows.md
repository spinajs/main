# Move, delete and import rows without breaking access

Moving a folder changes who may see everything inside it; deleting a project must not leave its grants behind for the next row with that id; a bulk import must not create rows that no grant reaches. authz-orm handles all three for writes that go through the ORM, and gives you a rebuild for the writes that do not.

## When to use

- Users move items between folders, projects or orgs.
- You delete containers that carry role assignments, share links or settings.
- You load rows with raw SQL, a script or a database tool, or you suspect the ancestor table has drifted.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-orm`, `@spinajs/orm`, `@spinajs/cli` for the commands
- A tree of `@AccessResource` models with `@Parent` columns and the authz tables migrated: see [Grant access on a project and reach every row below it](04-grant-on-a-parent-and-reach-every-row-below.md)
- `authz.admin.backend: 'DbAuthzAdminBackend'`, so a delete and the removal of its grants commit together

## Steps

1. **Move rows through the ORM.** An update of a `@Parent` column recomputes the moved rows and everything below them in the update's transaction. `reparent()` moves many rows with one statement. Check the target first: the ORM keeps the table right but authorizes nothing ([Check a row before you create, change or delete it](02-check-a-row-before-you-change-it.md)).
2. **Delete rows through the ORM.** The delete drops the row's ancestor links and recomputes what was below it. It also forgets every assignment, link, rule, policy and scope attribute held at the row's scope, so an id reused later inherits nothing.
3. **After a write past the ORM, rebuild.** Inside the import's own transaction, call `rebuildFrom()` with the transaction's driver and the new rows. For a whole table, run the CLI command afterwards.

```ts sample
import { authz, currentPrincipal } from '@spinajs/authz';
import { AccessResource, Parent, rebuildFrom, reparent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('folder')
@Model('folders')
export class Folder extends ModelBase<Folder> {
  @Primary()
  public id!: number;

  @Parent('folder', { nullable: true })
  public parent_id!: number | null;

  @Parent('project')
  public project_id!: number;

  public name!: string;
}

@AccessResource('doc')
@Model('docs')
export class Doc extends ModelBase<Doc> {
  @Primary()
  public id!: number;

  @Parent('folder')
  public folder_id!: number;

  public title!: string;
}

/** Moves folders, with all their subfolders and documents, under an archive folder. */
export async function archiveFolders(ids: number[], archiveId: number) {
  const me = currentPrincipal();
  await authz().assert(me, 'folder:create', { type: 'folder', id: String(archiveId) });
  const decisions = await authz().checkAll(
    me,
    ids.map((id) => ({ permission: 'folder:update', resource: { type: 'folder', id: String(id) } })),
  );
  if (decisions.some((d) => !d.allowed || d.residual.op !== 'true')) throw new Error('some folders may not be moved');
  // Folder has two @Parent columns, so name the one to write
  return await reparent(Folder, ids, archiveId, 'parent_id');
}

export async function deleteFolder(id: number) {
  const folder = await Folder.getOrFail(id);
  await authz().assert(currentPrincipal(), 'folder:delete', folder);
  await folder.destroy();
}

/** A fast import that bypasses the models; the new rows get their ancestors in the same transaction. */
export async function importDocs(rows: { id: number; folder_id: number; title: string }[]) {
  await Doc.transaction(async (trx) => {
    await trx.insert().into('docs').values(rows);
    await rebuildFrom(
      trx,
      rows.map((row) => ({ type: 'doc', id: String(row.id) })),
    );
  });
}
```

4. **Verify the table, and repair it.** `authz:ancestors-verify` compares the table with the `@Parent` columns and exits with code 1 on any difference; run it in CI or after a deployment that imported data. `authz:ancestors-rebuild` rewrites the rows of a type, or of every type.

```sh
npx spinajs authz:ancestors-verify
npx spinajs authz:ancestors-rebuild doc
```

## How it works

1. `AncestorObserver` takes part in the [ORM write capture](../../orm/25-write-capture.md). Before a delete or a `@Parent` update it reads the keys of the rows the write reaches, as `SYSTEM`; after the statement it updates `authz_resource_ancestor` in the same transaction. It opens one when the caller has none.
2. A move recomputes the moved rows and every resource the table lists below them. After the commit it publishes one change on the authz `ChangeBus` naming the moved rows (`*` past 1000 rows), so cached decisions about them and their subtrees are dropped.
3. A delete removes the row's links, recomputes its subtree without it, and forgets its scope. With `DbAuthzAdminBackend` the forget runs in the delete's transaction; after the commit one change is published and an audit entry `resource-deleted` is written per row.
4. `authz:ancestors-rebuild` locks the tables it reads against writes, deletes the type's rows and inserts the expected ones in one transaction per type. Reads go on meanwhile on PostgreSQL and MySQL.

Details: [The ancestor table](../06-ancestor-table.md).

## Variations

- **One row at a time.** `folder.parent_id = archiveId; await folder.update()` moves one row the same way; an unchanged value writes nothing and publishes nothing.
- **Soft delete and archive.** A `@SoftDelete` or `@Archived` row disappears from checks and lists and comes back on restore; its grants stay, and the change is published so caches follow.
- **Types the CLI process does not load.** A rebuild refuses to drop links to a parent type that no loaded module declares; `--prune` deletes them on purpose, `--allow-empty` lets a type lose all its links.
- **Refuse writes that history cannot replay.** With `authz.orm.requireHistory: true`, writes past the model of a resource table (like the `driver.insert()` above) are refused, so decision replay stays complete ([Declaring access resources](../04-access-resources.md#writes-that-must-reach-the-history)).

## Pitfalls

- **Raw SQL, `driver.update()`, `truncate()` and triggers are invisible.** Rows they write have no ancestors, and rows they delete keep their grants. Rebuild afterwards, or write through the models.
- **Children keep pointing at a deleted parent.** A row created later with the same id inherits the children whose `@Parent` column still names it. Clear or move the children (`ON DELETE SET NULL` or `CASCADE`), and do not reuse ids.
- **Other processes hear a move only on a shared bus.** With the default `InProcessChangeBus`, other app instances keep cached decisions until `authz.cache.ttlSeconds` runs out. Use a cross-process bus such as `MessageBusChangeBus` of [`@spinajs/authz-cache`](../../authz-cache/README.md) ([Caching and change propagation](../../authz/06-caching-and-change-propagation.md)).
- **Inserts without returned keys get no links.** A multi-row insert without `RETURNING` on MSSQL or SQLite reports no ids, so it leaves the rows without ancestors and logs a warning; run `authz:ancestors-rebuild`.
- **Run one rebuild at a time.** A second rebuild on PostgreSQL waits up to 5 s and then fails; on MSSQL two rebuilds can deadlock.

## See also

- [The ancestor table](../06-ancestor-table.md)
- [Single-object checks](../05-single-object-checks.md#important-behaviour)
- [Write capture](../../orm/25-write-capture.md) in the ORM docs
- [Run writes in a transaction](../../orm/recipes/04-run-writes-in-a-transaction.md) in the ORM recipes
