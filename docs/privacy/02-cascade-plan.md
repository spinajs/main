# The cascade plan

Export and erasure of a person walk a **cascade plan**: the subject model's row, then every table whose rows belong
to it, in an order that keeps foreign keys valid. The plan is read from the relations of the models
(`@BelongsTo`, `@HasMany`, `@HasManyToMany`; `@Query` and `@Virtual` relations are skipped), never from data.

```ts
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { PersonalDataRegistry, cascadePlan, graphFromOrm } from '@spinajs/privacy';

const orm = await DI.resolve(Orm);
const registry = await DI.resolve(PersonalDataRegistry);
const graph = graphFromOrm(orm.Models.map((m) => m.type));
const plan = cascadePlan(graph, 'User', {
  subjects: new Set(registry.subjects().map((s) => s.id)),
  personal: new Map(registry.personalModels().map((p) => [p.id, { erase: p.erase, columns: p.columns.map((c) => c.column) }])),
});
plan.steps; // [{ model: 'OrderNote', action: 'blank', … }, { model: 'Order', … }, { model: 'Newsletter', action: 'delete', … }, { model: 'User', … }]
```

## The graph

`graphFromOrm(models)` reads one edge per foreign key, from the referencing table to the referenced one: a
`@BelongsTo` gives `source.ForeignKey → target.PrimaryKey`, a `@HasMany` gives `target.ForeignKey → source.PrimaryKey`,
a `@HasManyToMany` gives the junction's two keys (with `via` naming the junction). A key declared from both sides is
one edge. `nullable` comes from the referencing column once the ORM read the table, else it is `undefined`. Read the
graph after the ORM has loaded its models: relation targets are resolved then.

The graph knows only declared relations: declare every key to a data-subject model as a relation. An undeclared
`TeamMember.UserId` leaves `TeamMember` unowned, so it is entered through `Team` and every member row of the
subject's teams joins the plan. A model with no primary key, or a composite one, has `pk: ''`: its rows have no single
key to be written by.

## Rules

1. The subject model is a step once, with `paths: [[]]`.
2. **Ownership.** A model with a direct key to a `@DataSubject` model belongs to the subject that key names. It is
   entered only through its direct keys to the subject being planned, one path per key. A model with a key only to
   another subject model is not entered at all.
3. **Subject models.** No edge enters a `@DataSubject` model: not a self reference (`User.ManagerId`), not a cycle
   back to the subject (`Team.OwnerId → User`, then `User.TeamId → Team`), not another subject's key
   (`Customer.AccountManagerId → User`).
4. Other models are entered by walking keys that point into a reached model, owned models included.
5. A model already on a path is not walked again from it (cycles stop); the longer path is added to its `paths`.
6. **Order.** A referencing table comes before the table it references. Inside a cycle there is no such order: those
   steps go by their longest path, longest first, then by model id, so a plan is stable.
7. **Actions.** A reached model with personal columns gets its model's `erase` (`blank` by default, or `delete`); a
   reached model without personal columns gets `keep`, so the report shows what stays.
8. **Coverage.** The planner runs rules 1-5 for every subject model. A personal model another subject's plan reaches is
   listed in `otherSubjects` (informational; the subject models themselves are not listed); a personal model no plan
   reaches, as a step or outward, is listed in `unreachable`.

9. **Outward.** From the subject row and from every `blank` or `delete` step, a key that points one hop out to a
   personal model is followed into `outward`: `User.AddressId → Address` takes 42's address. It is never followed
   into a `@DataSubject` model, into a model with a direct key to any subject model, or into a model that is already a
   step, and never from a `keep` step. At erasure an outward row is **shared**, and left as it is, when a row outside
   this erasure's key sets references it; otherwise it is blanked, whatever its model's `erase`. Export includes
   outward rows that are not shared.
10. **References to deleted rows.** Every key into a `delete` step, from a model in the plan or not and whatever its
    action, is checked: a nullable key becomes a `nullify` step (its rows get `NULL` there before the delete, whoever
    they belong to); a `NOT NULL` key is `blocked` with `references-deleted-rows`, a key of unknown nullability
    (the table was not read) with `unknown-nullability`. A `delete` step that runs earlier and was entered through that
    key is not checked: it removes every row that holds the key. One entered only through another key is checked:
    `NewsletterClick(UserId, NewsletterId)` set to `delete` is entered through `UserId`, so the clicks of other users
    on the subject's newsletters still hold `NewsletterId`. A database `ON DELETE CASCADE` therefore never removes a
    row the plan leaves, and a foreign key never fails halfway through.
11. **Cycles.** A `delete` step inside a cycle is `blocked` with `delete-in-cycle`: no order deletes it without a
    dangling key.

Erasure refuses while `blocked` is not empty, naming each model, key and reason. What each reason asks of the app:

| Reason | Change one of |
| --- | --- |
| `references-deleted-rows` | mark the referencing model `@PersonalData.Model({ erase: 'delete' })`, or make its key nullable |
| `unknown-nullability` | let the ORM read the table (create it, boot with table info), then the key is checked as above |
| `delete-in-cycle` | change one model of the cycle to `erase: 'blank'` |

`paths` lists every path from the subject's table to the step's table, the edge nearest the subject first; the keys
of a step are the union over its paths.

## Examples

**A shared table.** `TeamMember(TeamId → Team, UserId → User)` and `Team(OwnerId → User)`. User 42 owns team 5,
whose members are 42, 7 and 9. `TeamMember` has a direct key to `User`, so it is entered only through `UserId`: the
plan of 42 takes 42's membership rows, not 7's and 9's, although they reference 42's team. `TeamSettings(TeamId →
Team)` has no key to a subject and is entered through `Team`: its path is `Team.OwnerId`, `TeamSettings.TeamId`.

**The manager and the cycle.** `User.ManagerId → User` and `User.TeamId → Team`: neither edge enters `User`, so the
plan of 42 never reaches the users 42 manages or the members of 42's team through them. `User` is a step once.

**Another subject.** `@DataSubject Customer(AccountManagerId → User)` and `CustomerNote(CustomerId → Customer)`: the
plan of a user holds neither, even for the customers that user manages. `CustomerNote` is in `otherSubjects`.

**Entered only through one key.** `OrderItem(OrderId → Order, ReviewerId → User)` is owned by `User` through
`ReviewerId`, so it is entered only there, and `onlyThrough` is `['ReviewerId']`. The items of 42's orders that
someone else reviewed are neither exported nor erased with 42.

**A self reference that is not a subject.** `OrderNote.ReplyToId → OrderNote` pulls the direct replies to the
subject's notes into the plan, wherever a reply sits, possibly on another person's order: `OrderNote` has a path
through `OrderId` and a longer one through `ReplyToId`. The walk does not enter `OrderNote` twice on one path (rule 5),
so a reply to a reply is not reached.

**Two keys to the subject.** `Message(SenderId → User, RecipientId → User)` has a path per key. A message between 42
and 7 belongs to both: exporting either includes it, erasing either blanks it.
