# Send logs to different places per environment

Read colored lines on your machine, ship one JSON object per line from production, and keep errors and audit events in files of their own. Targets say where entries go; rules say which loggers and levels reach each target. All of it is configuration.

## When to use

- Development wants a readable console; production runs in a container whose platform collects `stdout`.
- Errors should also land in a file an on-call engineer can open.
- Audit or security loggers must go to their own sink and nowhere else.
- One chatty module (`db.pool`) should log at `trace` without flooding everything else.

## What you need

- Packages: `@spinajs/log`, `@spinajs/configuration`
- An app config directory, eg. `config/` in the working directory. Environment files (`logger.dev.js`, `logger.prod.js`) load by `APP_ENV`; see [`@spinajs/configuration` environments](../../configuration/02-environments.md).

## Steps

1. Declare the targets. A target has a `name` that rules refer to and a `type`: `ConsoleTarget`, `JsonTarget`, `FileTarget`, `JsonFileTarget`, a wrapper or your own class.
2. Add rules. Each rule has a logger-name glob (`name`), the lowest level it routes (`level`), an optional highest level (`maxLevel`) and one or more targets.
3. Put the specific rules with `final: true` **before** the catch-all `*` rule, so the loggers they match stop there.
4. Put the parts that differ per environment into environment files. The app's own config files replace arrays, so `logger.prod.js` replaces the `targets` and `rules` of `logger.js`.

```js title="config/logger.js"
// development and every environment without its own file
export default {
  logger: {
    targets: [
      { name: 'Console', type: 'ConsoleTarget', layout: '${time} ${level} ${message} (${logger})' },
      { name: 'Audit', type: 'JsonFileTarget', options: { path: 'logs/audit.ndjson' } },
    ],
    rules: [
      { name: 'audit.*', level: 'trace', target: 'Audit', final: true },
      { name: 'db.pool', level: 'trace', target: 'Console', final: true },
      { name: '*', level: 'debug', target: 'Console' },
    ],
  },
};
```

```js title="config/logger.prod.js"
// replaces targets and rules above when APP_ENV is prod or production
export default {
  logger: {
    targets: [
      { name: 'Json', type: 'JsonTarget', stream: 'stdout' },
      { name: 'Errors', type: 'FileTarget', options: { path: 'logs/errors.log' } },
      { name: 'Audit', type: 'JsonFileTarget', options: { path: 'logs/audit.ndjson' } },
    ],
    rules: [
      { name: 'audit.*', level: 'trace', target: ['Audit', 'Json'], final: true },
      { name: '*', level: 'info', target: 'Json' },
      { name: '*', level: 'error', target: 'Errors' },
    ],
  },
};
```

5. Log as usual. Code never names a target; the logger name and the level decide.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';

async function main() {
  await DI.resolve(Configuration);

  const orders = DI.resolve(Log, ['orders']);
  const audit = DI.resolve(Log, ['audit.roles']);

  orders.debug({ orderId: 1042 }, 'pricing order ${orderId}');
  orders.info({ orderId: 1042, totalCents: 15900 }, 'order ${orderId} placed');
  orders.error(new Error('payment gateway timeout'), 'order %d not charged', 1042);

  audit.security({ actorId: 'u-1', userId: 'u-7', role: 'admin' }, '${actorId} granted ${role} to ${userId}');
}

void main();
```

In development, `orders` writes three console lines and the audit entry goes only to `logs/audit.ndjson`. In production, `orders.debug` is dropped by the level gate, `info` and `error` go to `stdout` as JSON, the error also goes to `logs/errors.log`, and the audit entry goes to the audit file and `stdout`.

## How it works

- Every rule whose glob matches the logger name applies, in config order. A matched rule with `final: true` stops the walk; the rules before it still apply.
- A target reached by several rules gets each entry once. Its level windows add up: `info..info` and `error..error` to one target routes `info` and `error`, not `warn`.
- The lowest `level` of a logger's rules is its fast gate: calls below it return before an entry is built.
- A logger matches rules once, on first resolve. Changing config later does not change loggers that exist.
- With no `logger.targets` and `logger.rules` at all, every logger goes to one `ConsoleTarget` at every level.

See [Configuration and rules](../02-configuration-and-rules.md) for every key, the glob forms and schema validation.

## Variations

- **Turn one sink on per environment without a second file.** `enabled: false` on a target means it is never built and rules naming it skip it:

  ```js
  { name: 'Errors', type: 'FileTarget', enabled: process.env.NODE_ENV === 'production', options: { path: 'logs/errors.log' } }
  ```

- **Split levels between sinks.** `{ name: '*', level: 'info', maxLevel: 'warn', target: 'App' }` and `{ name: '*', level: 'error', target: 'Alerts' }` send `info..warn` to one target and `error` and above to another.
- **Change the console colors.** `theme` on a `ConsoleTarget` maps levels to styles, eg. `theme: { warn: ['bold', 'yellow'] }`. See [Console, JSON and memory targets](../04-console-json-memory-targets.md#configuration).
- **Print the caller.** Add `${callsite}` to a text layout to print `file:line` of the log call. Loggers whose targets do not use it never pay for it. See [Layouts](../03-layouts.md#callsite).
- **Print context fields.** Any entry variable works in a layout: `'${time} ${level} [${requestId}] ${message}'`. See [Add a request id and trace id to every log line](04-add-request-context.md).

## Pitfalls

- **`final` after the catch-all does nothing.** `*` already routed the logger to the console. Put `final` rules first.
- **Two definitions of one singleton type.** `ConsoleTarget`, `JsonTarget` and `MemoryTarget` are singletons: a second `JsonTarget` definition reuses the first one's instance and options, and a logger routed to both writes each entry twice. Keep one definition per singleton type and split by rules.
- **A typo in a rule's target name** throws `InvalidOption`, which names the rule and the target, for the first logger, also when the rule is for other loggers. A rule that names only disabled targets routes nowhere, silently.
- **`${logger}` in a file `path` is the target name**, not the logger name. One file target per file you want.
- **Raising the level of a logger does not route it.** `log.setLevel('trace')` lets `trace` calls past the gate, but no target takes them unless a rule's window holds `trace`.

## See also

- [Configuration and rules](../02-configuration-and-rules.md)
- [Console, JSON and memory targets](../04-console-json-memory-targets.md)
- [Layouts](../03-layouts.md)
- [Write log files that rotate and clean up after themselves](03-write-rotating-log-files.md)
