# Relation columns

Whether a user may open a document often depends on columns of the document: its folder, its owner. The package records these columns for every `@AccessResource` model, so a replay knows who owned the row at the decision.

## How it works

1. When the ORM resolves, the package registers the `@Parent`, `@Owner` and `@Relation` columns of each resource model for row history, on the trail `authz-state`.
2. Only these columns are stored. An update that changes none of them records nothing.
3. A replay reads the row now, undoes the later changes, and takes the relation as it was.

No authz domain has to boot. A queue worker or a seed that imports the package records its writes too. A model that becomes a resource later is registered at its first write.

## Leave a model out

```ts sample
import { AccessResource, Owner } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('draft', { changelog: false })
@Model('drafts')
export class Draft extends ModelBase<Draft> {
  @Primary()
  public id!: number;

  @Owner()
  public author_id!: string;
}
```

A decision that read a relation of `draft` is then `unreplayable`.

## Refuse unrecorded writes

Set `authz.orm.requireHistory` in the configuration every process shares:

```ts sample
export default {
  authz: { orm: { requireHistory: true } },
};
```

A process that writes a relation column without this package is then refused with `UnrecordedResourceWrite`. So is a write past the model, such as `Model.truncate()`. The rules are in [Writes that must reach the history](../authz-orm/04-access-resources.md#writes-that-must-reach-the-history).

> [!WARNING]
> Do not add resource tables to `db.WriteCapture.Required`. That check expects whole rows, so it would refuse every update that changes no relation column.

## Models the application tracks itself

A model with `@History()`, `registerHistory` or an `audit.data.rules` entry stays on its own trail:

| Its history | A replay |
| --- | --- |
| Is on the trail `history` and records every relation column | Reads the relations there |
| Leaves out, excludes or masks a relation column | Treats that relation as a gap |
| Is on another trail | Treats the relations as gaps |

Do not put `@History(false)` on a resource model: its coverage then starts again at every boot. Use `changelog: false`.

## What is not recorded

These models are not recorded, and a decision that read their relations is `unreplayable`:

- a composite key, or a key that `@Uuid()` stores as bytes;
- a model without a table;
- two model classes on one table.

## Important behaviour

- **The root container.** The package reads the ORM of the root container. An ORM resolved in a child container is not seen: there the migration of the `authz-state` trail fails, and so does an insert through a model once `@spinajs/orm-history` is imported. The replay itself uses the parts of the container that `DecisionReplay` was resolved in.
- **Import the registering module.** When `registerAccessResource()` runs in a module of its own, import that module in every process that writes the model.
- **Only an application starts the coverage.** A migration or a CLI command records its writes, but the table counts as recorded from the first boot of a server or worker.
- **Unreported keys.** When the driver reports no keys for an insert, such as a multi-row insert on MSSQL, the coverage of the table starts again at that moment.
- **Changing a primary key fails** with `HistoryWriteError`: delete the row and insert it.
- **Erasing.** After `forget` on a recorded row, decisions older than its erased events are `unreplayable`.

## Related

- [Declaring access resources](../authz-orm/04-access-resources.md)
- [Recording authz state](01-recording-authz-state.md)
