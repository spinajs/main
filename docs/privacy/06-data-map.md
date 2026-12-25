# Data map and the plan from the manifest

`spinajs build` records every `@PersonalData`, `@PersonalData.Model` and `@DataSubject` declaration in the manifest's
`personalData` section, next to the models and their relations. Two things are read from it without a database:
the **data map** (which personal data the app holds, where, for how long and why) and the **cascade plan** of a
data subject type, the same plan erasure walks at run time.

## The data map

`spinajs privacy:map` prints the data map of `app.manifest.json`, as Markdown by default:

```bash
spinajs privacy:map                       # Markdown: the data subjects, then one section per personal model
spinajs privacy:map --format json         # the DataMap object, for a compliance report or a GRC tool
spinajs privacy:map -m build/app.manifest.json
spinajs privacy:map --format json -o data-map.json
```

The map is `dataMap(manifest)` of `@spinajs/manifest` and the Markdown is `dataMapMarkdown(map)`; the
[manifest reference](../manifest/07-recorded-facts.md#data-map) describes both. A category the build could not read as a
literal shows as `?`. Prefer `-o <file>` in scripts: an app that logs to the console writes its log lines to
stdout too.

## The plan from the manifest

`graphFromManifest(manifest)` reads the relation graph from the manifest's `models` as `graphFromOrm` reads it from
the ORM at run time (see [The cascade plan](02-cascade-plan.md#the-graph)): a `belongsTo` gives
`owner.foreignKey → target.primaryKey`, a `hasMany` gives `target.foreignKey → owner.primaryKey`, a
`hasManyToMany` the junction's two keys. An absent `primaryKey` is the primary key of the target (`belongsTo`) or of
the owner (`hasMany`, `hasManyToMany`), an absent many-to-many `foreignKey` the target's primary key. Models are named
by class, as the ORM names them; a manifest with two models of one class name, or a relation to a model it does not
list, is refused with `InvalidArgument`.

```ts
import { readManifest } from '@spinajs/manifest';
import { cascadePlan, graphFromManifest } from '@spinajs/privacy';

const graph = graphFromManifest(await readManifest('app.manifest.json'));
```

The manifest records a column's TypeScript type, not its table, so every edge has `nullable: undefined`. The plan
from the manifest therefore lists no `nullify` step: every key into the rows of an `erase: 'delete'` model is
`blocked` as `unknown-nullability`, and `privacy:plan` prints it as **check nullability**. At run time, with the table
read, erasure nullifies such a key when the column is nullable and refuses when it is not.

Apart from nullability, the plan from the manifest is the plan erasure walks: the package's tests build both from
the same models and compare them. The manifest is as current as the last `spinajs build`; `privacy:erase` without
`--yes` prints the run-time plan, the one erasure walks.

```bash
spinajs privacy:plan users
```

For the models of the package's tests it prints (shortened):

```text
erasure plan of User (users), referencing tables first:
  TeamSettings (team_settings): blank Motto
  TeamMember (team_members): blank Nickname; entered only through UserId
  OrderNote (order_notes): blank Text
  OrderItem (order_items): blank Comment; entered only through ReviewerId
  Order (orders): blank DeliveryAddress
  Newsletter (newsletters): delete the rows
  Message (messages): blank Body
  Team (teams): keep, keys followed only
  User (users): blank Email, Name
outward: Address (addresses) through User.AddressId: blank DoorCode, Street unless a row outside the erasure references it
personal models of other data subjects, not erased with this one: CustomerNote
personal models no plan reaches: Device, Phonebook
```

"entered only through" names the key of an owned model (one with a direct key to the subject) that the plan
follows; its other keys into the plan are not followed, so an `OrderItem` of 42's order that someone else reviewed is
neither exported nor erased with 42.
