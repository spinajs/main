# @spinajs/audit-authn

For editing this package. Behaviour and API: [docs/audit-authn/README.md](../../docs/audit-authn/README.md); read
[Authentication events](../../docs/audit/05-authn.md) before changing what is recorded. One class,
`AuthnAuditRecorder`, listens to the events of `@spinajs/authn` and writes them to a trail of `@spinajs/audit`. A
mistake here writes an email address in clear, lets a login pass that the trail should have stopped, or stops logins
while the audit store is down.

## Test

From `packages/audit-authn`, one file or one test:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.
No live service is needed.

- `audit`, `authn`, `authn-testing` and `testing` are loaded from their built `lib/`: rebuild a changed one first.
- Most cases are in `recorder.test.ts`. Its `appWith(authn)` boots a test application with the trails of `TRAILS`
  and the given `audit.authn` section: add a trail for a new case to `TRAILS`. `MemoryAuditStore` of
  `@spinajs/audit/testing` is the store. Its rows are static: call `clear()` before each case, `failNext(n)` to make
  the next writes fail, `events(trail)` to read.
- On a trail with `onFailure: 'continue'` the recorder only buffers: read the trail after `flush()`.
- `login.test.ts` holds the rules that need a whole login, `log-conformance.test.ts` runs the shared behaviour cases of
  `authn-testing` and checks every log line they wrote.

## Invariants

- **`blocking` is true exactly when the trail's `onFailure` is `reject`.** `AuthnAudit` gives a success event to a
  blocking listener first and stops the operation when it throws. Always true would make the audit store a condition for
  every login; always false would let a login pass that nobody recorded. Held by "is blocking, and records a success
  event before the publish resolves" and "a continue trail never blocks …".
- **A trail that cannot be read counts as rejecting.** `blocking` catches the error and answers `true`, so that `on`
  throws it where `AuthnAudit` can turn it into a refusal. Held by "ready() refuses a trail that is not configured, and
  a success event is then stopped, not thrown through".
- **`ready()` checks the trail and its store**, because authn calls it once, when it resolves its listeners: a wrong
  name then fails the boot and not each login. Held by "ready() refuses a trail whose store is not registered …".
- **The subject is a column of its own, and no rule of a trail can mask it.** So an event gets no subject when a path in
  `omit`, `mask` or `hash` reaches any part of `data.identity`, `data.*` included, and it carries
  `data.subjectOmitted: true` instead. Held by "names no subject on a trail that drops the identity (…)" and "agrees
  with the core on every path form …"; the second compares with what the core really masks, so add a new path form there.
- **A subject that is empty or wider than `AUDIT_WIDTHS` is left out.** `record` refuses the whole event for it, and on
  a rejecting trail that would stop the login of that account. Held by "names no subject the trail could not store, and
  keeps the identity in data".
- **On the log store an id that holds `@` is hashed even when the trail's own `hash` list is empty**, and
  `data.userAgent` and `data.detail` are not written. An account may be named by its email, and a log is read by more
  people than a table. Held by "on a log trail with no hash list, still hashes an identity that may be an email …" and
  by `log-conformance.test.ts`.
- **`type`, `strategy` and `reason` that hold `@` are written as `?`.** They come from strategies of the application.
  The test "leaves out what the event does not carry, never writes free text that holds an @ …" covers `strategy` only;
  no test holds the other two.
- **One recorder per container** (`@PerChildInstance`), as `AuthnAudit` is: a child container records into the trail its
  own configuration names. No test holds this by name; `login.test.ts` and `log-conformance.test.ts` rely on it, since
  they configure the trail in a child container only.
- **`flush()` writes the buffer of a `continue` trail.** `AuthnAudit` calls it when it settles and when the process
  ends; without it the last events of a process are lost. Held by "delivered through AuthnAudit, a publish reaches the
  trail once the listeners are flushed".

## Where a change reaches further

- **The names under `data`** (`identity`, `actor`, `ip`, `session`): `SECURITY_HASH_PATHS` in
  `packages/audit/src/trails.ts` lists them by name for the built-in `security` trail. A renamed field is written in
  clear until that list changes too. "records a security event with every identifier hashed and no subject" fails then.
- **Any field of the event, its width or its default**: applications query `data.*` in the tables they keep, and
  `docs/audit/05-authn.md` and `docs/authn/06-audit-events.md` describe the mapping field by field.
- **The path rule of a trail** (`*` stands for one segment) is defined in `packages/audit/src/mask.ts`. It is copied
  here and, for `data.path`, in `packages/audit-fs/src/rules.ts`.
- **`audit.authn.trail`** (schema in `src/schema.ts`) names the trail; unset is the built-in `security`.
- **The time limit of the recorder** is `authn.audit.listenerTimeoutMs`, a key of `@spinajs/authn`.

## Old patterns

They break the rules of `using-di`, `shared-helpers` and `using-testing`. Do not copy or extend them: `reachesIdentity`,
a second copy of the core's path rule (let the audit core answer which paths a trail hides); the `Container` field that
only feeds `audit(container)`, `auditStore()` and `trailConfig()` (inject `AuditService` for the first; the other two
have no injectable form yet); `LOG_STORE`, a class name as text (compare with the exported class); `securityInput` and
`SecurityInputOptions`, exported for the tests only, and `logRedaction`, which `docs/audit/05-authn.md` also names (test
through the recorder). In `test/`: `bind`, `LineLog` and the hand-made configuration classes and child containers of
`login.test.ts` and `log-conformance.test.ts` (use `createTestApp`, and the real log with a memory target);
`config-defaults.test.ts` imports `@spinajs/log`, which `package.json` does not list.
