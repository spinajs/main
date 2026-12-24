# Build file paths and log lines from `${...}` templates

Config values such as a log file path or a SQLite file name often depend on the date, the environment or the machine. Write them as templates (`logs/${logger}-${date:yyyy-MM-dd}.log`) and expand them with `format()`. The log targets and the SQLite driver already expand their paths this way, and your own services can do the same.

## When to use

- A file name needs today's date, the process id, the host name or an environment variable.
- A path should point to the OS data, cache or temp directory on Windows, macOS and Linux alike.
- A line or file name mixes fixed text with values known only at the call (an order id, a counter).
- Part of a line should appear only when a value is present (an error, an order id).

## What you need

- Packages: `@spinajs/configuration-common` (also re-exported by `@spinajs/configuration`)
- No setup: importing the package registers the [built-in variables](../02-built-in-variables.md).

## Steps

1. Write the template. Use the built-in variables for values the process knows: `${date:<luxon format>}`, `${path:data}`, `${env:NAME}`, `${hostname}`, `${pid}`.
2. Pass the values only the caller knows in the first argument of `format()`. A plain value is inserted as is, a function is called with the option after `:`, and an object gives its property named by the option.
3. Wrap optional parts in `${?name}...${/name}`. The part is dropped when `name` is missing, `''` or `false`.

```ts sample
import { format } from '@spinajs/configuration-common';

// "/home/alice/.local/share/acme-shop/prod/shop.sqlite" on Linux with APP_ENV=prod
const dbFile = format(null, '${path:data}/acme-shop/${env:APP_ENV}/shop.sqlite');

// "logs/audit-2026-12-04.log"
const logFile = format({ logger: 'audit' }, 'logs/${logger}-${date:yyyy-MM-dd}.log');

let sequence = 0;

// "export-C-1042-PL-0001.csv"
const exportFile = format(
  {
    customer: { id: 'C-1042', country: () => 'PL' },
    seq: (width: string | null) => String(++sequence).padStart(Number(width ?? 1), '0'),
  },
  'export-${customer:id}-${customer:country}-${seq:4}.csv',
);

const layout = '${time} ${level} ${message}${?orderId} (order ${orderId})${/orderId}';

// "10:02:11.123 info payment captured (order 1042)"
const withOrder = format({ level: 'info', message: 'payment captured', orderId: 1042 }, layout);

// "10:02:11.124 info cart emptied"
const withoutOrder = format({ level: 'info', message: 'cart emptied' }, layout);

console.log(dbFile, logFile, exportFile, withOrder, withoutOrder);
```

4. Put templates in configuration where a package expands them. A [file log target](../../log/05-file-target.md) expands `options.path` on every append, with `${logger}` set to the target name, so a date in the path starts a new file each day. The [SQLite driver](../../orm-sqlite/01-connection.md) expands `Filename` when it connects.

```js title="config/app.js"
module.exports = {
  logger: {
    targets: [{ name: 'orders', type: 'FileTarget', options: { path: 'logs/${logger}-${date:yyyy-MM-dd}.log' } }],
    rules: [{ name: 'orders*', level: 'info', target: 'orders' }],
  },
  db: {
    Connections: [{ Name: 'main', Driver: 'orm-driver-sqlite', Filename: './data/app-${env:APP_ENV}.sqlite' }],
  },
};
```

## How it works

`format(customVars, layout)` first removes the conditional blocks whose value is not set, then replaces each `${name}` or `${name:option}` in order. A key in `customVars` wins; otherwise the registered `ConfigVariable` with that `Name` is called with the option; otherwise the placeholder becomes `''`. It is synchronous and never throws for unknown names. When `customVars.message` is set, it is expanded first, so a message can hold its own placeholders.

The full rules, including how numbers, functions and objects are inserted, are in [Templating with `format()`](../01-templating.md).

## Variations

- **Expand once, not per call.** When a configured path holds no per-call values, call `format(null, cfg.path)` at startup and keep the result.
- **Per-call override of a built-in.** A custom key with the same name wins: `format({ hostname: 'web-01' }, '${hostname}')` prints `web-01`.
- **UTC and epoch time.** `${utcdate:yyyy-MM-dd}`, `${utctime}` and `${timestamp:s}` (seconds) or `${timestamp}` (milliseconds) avoid local time zones in file names.
- **Unique names.** `${uuid}` gives a new UUID for every placeholder, also twice in one template.
- **Browser builds.** The browser entry (`@spinajs/configuration-common/browser`) has no `env`, `path`, `hostname`, `user`, `platform`, `arch`, `cwd`, `pid` or `uuid`; those placeholders expand to `''`. Date and time variables work.

## Pitfalls

- **Unknown names and unset environment variables expand to `''`.** `${env:APP_ENV}` without `APP_ENV` turns `acme-shop/${env:APP_ENV}/shop.sqlite` into `acme-shop//shop.sqlite`. Check required variables at startup.
- **Untrusted text in `message` is expanded.** A comment `"${env:DB_PASSWORD}"` passed as `message` prints the password. Put user input in another key: `format({ message: 'comment received', comment }, '${message}: ${comment}')`.
- **Log file paths are relative to the fs provider's base path.** The file target strips a leading `/`, so `/var/log/app.log` is written to `var/log/app.log` under that base path. Do not build a file target path from `${path:...}`; keep it relative and point the fs provider at the directory.
- **Options on plain values give `''`.** `format({ user: 'bob' }, '${user:upper}')` reads the property `upper` of a string. Pass a function to transform a value.
- **The SQLite parent directory must exist.** `format()` builds the path; it does not create directories.

## See also

- [Templating with `format()`](../01-templating.md)
- [Built-in variables](../02-built-in-variables.md)
- [Layouts](../../log/03-layouts.md): the per-entry variables a log target passes to `format()`
- [Add your own `${...}` variable](02-add-a-template-variable.md)
