---
name: using-testing
description: Use when writing or fixing a test in a SpinaJS package or app - booting a container or server, test configuration, a fake service, clock, queue or database, an HTTP request, a manifest, or a suite that fails only with others.
---

# Using @spinajs/testing in a test

For editing `packages/testing` itself, read `packages/testing/CLAUDE.md` instead. First look in the `test/` folder of
the package for a helper it has already (`test/common.ts`, `test/support/`), then run `graphify query "<what it fakes>"`.

Take the smallest boot that reaches the code:

| Need | Mechanism | Page in `docs/` |
| --- | --- | --- |
| A class with fakes, no configuration | Child container with the fakes, no app | `di/recipes/07-replace-dependencies-in-tests.md` |
| Services, configuration, a clean container per test | `useTestApp({ config, register, resolve })` of `@spinajs/testing` | `testing/01-create-test-app.md` |
| Two apps at once | `createTestApp({ scope: 'child' })` | `testing/recipes/03-apps-side-by-side.md` |
| Defaults or schema of a configuration | `configurationOf`, `configurationViolations` | `testing/recipes/02-test-configuration-schema.md` |
| A fresh database and rows | `createTestDatabase`, `defineFactory` of `@spinajs/testing-orm` | `testing-orm/01-test-databases.md` |
| The schema of a database you configured yourself | `migrateTestDatabase()` of `@spinajs/orm/testing` | `orm/10-migrations.md` |
| A request without a network | `http.port` `0`, start `HttpServer`, `fetch` its address on `127.0.0.1` | `recipes/10-test-the-app.md` |
| Replies checked against their types | `contractTesting: true` | `testing/02-contract-tests.md` |
| A boot from a manifest | `testManifest()`, `withManifest()` | `testing/03-manifests.md` |
| A whole login, a strategy or an MFA step | `createTestAuthn` of `@spinajs/authn-testing/core` | `authn-testing/09-test-login-service.md` |
| A signed-in user, a permission | `@spinajs/authn-testing`, `testHost` of `@spinajs/authz-testing` | `authn-testing/README.md`, `authz-testing/README.md` |
| Jobs without a broker | `MemoryQueueClient` of `@spinajs/queue/testing` | `queue/recipes/08-test-without-a-broker.md` |
| A store on DynamoDB, without AWS | `FakeDynamo` of `@spinajs/dynamodb/testing` | `dynamodb/README.md` |
| A session store you write | `runSessionProviderConformance` of `@spinajs/authn-session/testing` | `authn-session/05-writing-a-session-store.md` |
| Time in schedules and leases | `FakeClock` of the package's own `testing` export | `scheduler/recipes/08-test-with-a-fake-clock.md`, `durable/recipes/05-test-with-a-fake-clock.md` |
| Assert on the calls of hooks | `RecordingActionHook` of `@spinajs/hooks/testing` | `hooks/recipes/04-test-hooks.md` |
| Assert on log lines | Recording target | `log/recipes/07-capture-logs-in-tests.md` |
| Code that calls the client | A `fetch` double | `client/recipes/05-test-without-a-server.md` |

## What a test proves

- An assertion must be able to fail: break the code once and see it red. Usual traps: a check that a value is empty when
  it always is, two refusals with the same code, a test that awaits what it should prove.
- Test a rule once, where its caller meets it: a rule of a route with a request, not with a dispatcher of your own, and a
  rule of a service on the service.
- A service that DI builds in production is built by DI in at least one test. Where every test uses `new`, nobody notices
  an injection that is missing.
- Delete a test only when it is a copy, and name the living one in the PR body, or when it proves nothing.
- A case that cannot run calls `this.skip()`: it is reported as pending, never as passed.

## Rules

- Always `await app.dispose()` in `afterEach`; `useTestApp` does it. One root app at a time.
- Every test gets a fresh app. A list of services to reset between tests misses the next service that somebody adds.
- Never call `DI.clear()` or `DI.clearRegistry()` between tests: they remove what packages register on import, and
  nothing registers it again. `DI.clearCache()` keeps the registrations but drops the services without disposing them,
  so their timers and connections stay open.
- Import a package that registers itself at the top of the file. An import inside `register` is undone by `dispose()`.
- `config` replaces configuration files and goes through JSON. For functions, classes or dates pass `configuration`.
- `dispose()` does not undo `process.env`, timers, patched prototypes, files or listeners on `process`. Restore them,
  timers before `dispose()`.
- Create the database before the app; dispose the app first. Fakes go in `register`, before the first resolve, and
  not onto a real object with `Object.defineProperty`.
- Give the helper that sends a request the type of the reply, instead of a cast in each test.
- Export nothing from the main entry of a package only for its tests. A fake that other packages need goes in its
  `testing` entry.
- Tests load the compiled `lib/` of other packages: rebuild a changed dependency first.
- A suite on PostgreSQL, MySQL or another server skips itself when the server is down: read the skipped count before you
  say that it passed.
- A test that fails only in the whole suite (`http` and `queue` do this) is run alone before you look for the cause.
- Run one file. Where `.mocharc.json` has a `spec` glob, a file argument runs the whole suite: see the package's guide.
