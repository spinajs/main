# testing recipes

Task-first guides to `@spinajs/testing`: an isolated app per test, configuration schema tests, several apps at once and response contract checks.

| Recipe | Use it when |
| --- | --- |
| [Boot a fresh app for each test](01-fresh-app-per-test.md) | A test needs real configuration and services, fakes for the rest, and no leaks into the next test |
| [Test a configuration schema and the code that reads it](02-test-configuration-schema.md) | You ship a config schema or a `@Config` reader and want each rule and fallback tested |
| [Run several apps side by side](03-apps-side-by-side.md) | One test needs two apps with different configuration, or the root container must stay untouched |
| [Check every JSON response against its declared type](04-check-response-contracts.md) | Controller responses must match the types the manifest records |

Test databases and model factories live in `@spinajs/testing-orm`, which builds on this package: see [its docs](../../testing-orm/README.md).
