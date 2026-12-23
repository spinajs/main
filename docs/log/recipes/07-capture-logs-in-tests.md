# Check log output in tests

Assert that code logged what it should: the warning on bad input, the audit entry on a role change, the error with its code. Attach a recording target to one logger at run time, run the code, and read the entries back as structured data.

## When to use

- A log entry is part of the behaviour: an audit event, a security warning, an alert.
- A test must check the fields of an entry, not parse console text.
- Tests run in one process and must not see each other's loggers.

## What you need

- Packages: `@spinajs/log`, `@spinajs/di`, `@spinajs/configuration`
- Any test runner. The sample calls `node:assert` directly; put the setup lines in your runner's `beforeEach`.
- `process.env.TESTING` set for the test process, so `LogBotstrapper` does not install its `uncaughtException` and `unhandledRejection` handlers over the runner's.

## Steps

1. Write a recording target: a `LogTarget` that pushes every entry into an array. Make it `@NewInstance()`, so every attach gets an empty array of its own.
2. Before each test, call `await Log.clearLoggers()`. It flushes and disposes every logger, so the next resolve builds fresh ones from the current config.
3. Resolve the logger the code under test uses and attach the recorder with `addTarget(definition, { level })`. It returns the target instance.
4. Run the code, then assert on `entry.Level` and `entry.Variables`.
5. Detach with `await log.removeTarget(name)`.

```ts sample
import assert from 'node:assert';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ICommonTargetOptions, ILogEntry, Log, LogLevel, LogTarget } from '@spinajs/log';

@NewInstance()
@Injectable('RecordingTarget')
class RecordingTarget extends LogTarget<ICommonTargetOptions> {
  public Entries: ILogEntry[] = [];

  public write(entry: ILogEntry): void {
    this.Entries.push(entry);
  }
}

function grantRole(actorId: string, userId: string, role: string): void {
  const audit = DI.resolve(Log, ['audit.roles']);
  if (role === 'owner') {
    audit.warn({ actorId, userId, role }, '${actorId} tried to grant ${role}');
    return;
  }
  audit.security({ actorId, userId, role }, '${actorId} granted ${role} to ${userId}');
}

async function testGrantIsAudited() {
  await Log.clearLoggers();

  const log = DI.resolve(Log, ['audit.roles']);
  const recorder = log.addTarget({ name: 'Recorder', type: 'RecordingTarget' }, { level: 'trace' }) as RecordingTarget;

  grantRole('u-1', 'u-7', 'admin');
  grantRole('u-1', 'u-7', 'owner');
  await log.removeTarget('Recorder');

  assert.deepStrictEqual(
    recorder.Entries.map((e) => [e.Level, e.Variables.message]),
    [
      [LogLevel.Security, 'u-1 granted admin to u-7'],
      [LogLevel.Warn, 'u-1 tried to grant owner'],
    ],
  );
  assert.strictEqual(recorder.Entries[0].Variables.userId, 'u-7');
}

async function main() {
  process.env.TESTING = '1';
  await DI.resolve(Configuration);

  await testGrantIsAudited();
  console.log('ok');
}

void main();
```

## How it works

- `addTarget()` resolves the target by `type` through DI, like a target from config, gives it the level window `[level, maxLevel ?? 'security']` and lowers the logger's fast gate when needed. It affects that one logger only.
- A logger is cached by name in `Log.Loggers`. `Log.clearLoggers()` empties the cache, so a test cannot inherit a target another test attached.
- The recorder gets the entry after filters, exactly as a real target does: `Variables` holds the rendered `message`, `level`, `logger`, the call fields and, once the bootstrap loop ran, the ambient context.
- `removeTarget()` flushes the target, detaches it and never disposes it.

See [Runtime targets and levels](../13-runtime-targets-and-levels.md) for the full API.

## Variations

- **Silence the console in tests.** Route everything to `BlackHoleTarget` in the test config: `targets: [{ name: 'Null', type: 'BlackHoleTarget' }]`, `rules: [{ name: '*', level: 'trace', target: 'Null' }]`. Rules stay valid and nothing prints.
- **Read recent entries in the app itself.** `MemoryTarget` keeps the last `limit` entries of every logger routed to it. `DI.resolve<MemoryTarget>('MemoryTarget').getRecords()` returns them, oldest first, eg. for a crash report or a debug endpoint. See [Console, JSON and memory targets](../04-console-json-memory-targets.md#attach-the-last-50-log-lines-to-a-crash-report).
- **Debug one module in production.** The same calls work in a running app: attach a `debug` target to one logger from an admin action, lower its level with `log.setLevel('debug', false)`, and later call `await log.removeTarget(...)` and `log.resetLevel()`. See [Turn on debug logging for one module](../13-runtime-targets-and-levels.md#turn-on-debug-logging-for-one-module-from-an-admin-endpoint).
- **Assert only warnings and above.** `addTarget(def, { level: 'warn' })`; add `maxLevel` to cap the window.

## Pitfalls

- **A singleton target as the recorder.** `MemoryTarget` is a singleton: attached to one logger it is the same instance other loggers write to, already holding their entries. Use a `@NewInstance()` class, or call `clear()` first.
- **A logger resolved before `Configuration`** is a buffering proxy: `addTarget()` on it returns `undefined` and records nothing. Resolve `Configuration` first.
- **`setLevel()` alone shows nothing new.** It opens the gate but routes nowhere; a target whose window holds the level must be attached too.
- **Forgetting `clearLoggers()`.** Attached targets and level overrides live on the cached logger and leak into the next test.
- **Missing `TESTING`.** Without it, `LogBotstrapper` catches uncaught exceptions and rejections, logs them as `fatal`, flushes the targets and exits with 1, which ends the runner in the middle of the suite.

## See also

- [Runtime targets and levels](../13-runtime-targets-and-levels.md)
- [Custom targets](../08-custom-targets.md#assert-on-log-output-in-a-test)
- [Bootstrap, flushing and shutdown](../14-bootstrap-flushing-and-shutdown.md)
- [Add logging to a service](01-add-logging-to-a-service.md)
