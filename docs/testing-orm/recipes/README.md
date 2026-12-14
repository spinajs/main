# testing-orm recipes

Task-first guides to `@spinajs/testing-orm`: a migrated database per test, rows from model factories, rows with their owners, and copies of a migrated template.

| Recipe | Use it when |
| --- | --- |
| [Give each test its own migrated database](01-fresh-database-per-test.md) | Tests read and write through models and must not see each other's rows |
| [Create test rows with model factories](02-create-test-rows-with-factories.md) | Tests copy the same object literals to insert rows, or need unique values per row |
| [Create rows together with their owner](03-create-rows-with-their-owner.md) | The rows under test need a parent row through a foreign key |
| [Start every test from a copy of a migrated database](04-copy-a-migrated-template.md) | Running all migrations and seeds for every test is slow |

The app side of these tests comes from `@spinajs/testing`: see [testing recipes](../../testing/recipes/README.md). Models, relations and migrations: [orm recipes](../../orm/recipes/README.md).
