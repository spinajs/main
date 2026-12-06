# Validate settings and input at startup

Read environment variables into one typed settings object, check every value once, and stop with a clear message that names the bad setting. The same checks validate request input later.

## When to use

- A service reads its port, URLs, timeouts and flags from the environment and must fail fast on a typo.
- A value needs more than a type: a range, a fixed set of choices, a list split from one string, a duration.
- You want one error type with a field name and a code, so a caller can map it to a message or an HTTP 400.

## What you need

- Packages: `@spinajs/util`, `@spinajs/exceptions`, and `luxon` installed next to them (see [Install](../README.md#install)).

## Steps

1. Read plain values with the typed readers: `envRequired` for a value that must be set, `envInt` and `envBool` for numbers and flags, `envString` for optional text. They throw `InvalidArgument` with the variable name as `fieldName`.
2. Build a validator with `_check_arg(...checks)` for everything else, once, at module level. Each check validates or transforms the value it passes on.
3. Wrap a conversion that can throw any error, such as `TimeSpan.parse`, in `_convert`, so it fails as `InvalidArgument` too.
4. Catch `InvalidArgument` in one place, print `fieldName` and `errorCode`, and exit.

```ts sample
import { InvalidArgument } from '@spinajs/exceptions';
import {
  TimeSpan,
  _between,
  _check_arg,
  _convert,
  _default,
  _is_array_of,
  _is_string,
  _one_of,
  _reg_match,
  _to_lower,
  _trim,
  envBool,
  envInt,
  envRequired,
  envString,
  loggableEndpoint,
} from '@spinajs/util';

interface Settings {
  port: number;
  debug: boolean;
  logLevel: string;
  databaseUrl: string;
  requestTimeout: TimeSpan;
  allowedOrigins: string[];
}

const port = _check_arg(_between(1, 65535));
const logLevel = _check_arg(_default('info'), _is_string(), _trim(), _to_lower(), _one_of(['debug', 'info', 'warn', 'error']));
const duration = _check_arg(
  _default('00:00:30'),
  _convert((v: string) => TimeSpan.parse(v)!),
);
const origins = _check_arg(
  _default(''),
  _convert((v: string) => v.split(',').map((o) => o.trim()).filter((o) => o.length > 0)),
  _is_array_of(_reg_match(/^https:\/\/[^/]+$/)),
);

function loadSettings(): Settings {
  return {
    port: port(envInt('PORT', 8080), 'PORT') as number,
    debug: envBool('DEBUG', false)!,
    logLevel: logLevel(envString('LOG_LEVEL'), 'LOG_LEVEL') as string,
    databaseUrl: envRequired('DATABASE_URL'),
    requestTimeout: duration(envString('REQUEST_TIMEOUT'), 'REQUEST_TIMEOUT') as TimeSpan,
    allowedOrigins: origins(envString('ALLOWED_ORIGINS'), 'ALLOWED_ORIGINS') as string[],
  };
}

process.env.DATABASE_URL ??= 'postgres://app:s3cret@db.internal:5432/app';
process.env.ALLOWED_ORIGINS ??= 'https://app.example.com, https://admin.example.com';

try {
  const settings = loadSettings();
  console.log({
    ...settings,
    databaseUrl: loggableEndpoint(settings.databaseUrl),
    requestTimeout: settings.requestTimeout.toString(),
  });
  // { port: 8080, debug: false, logLevel: 'info', databaseUrl: 'postgres://db.internal:5432/app',
  //   requestTimeout: '00:00:30', allowedOrigins: [ 'https://app.example.com', 'https://admin.example.com' ] }
} catch (err) {
  if (err instanceof InvalidArgument) {
    console.error(`Invalid setting ${err.fieldName} (${err.errorCode}): ${err.message}`);
    process.exit(1);
  }
  throw err;
}
```

With `REQUEST_TIMEOUT=30` the app stops with `Invalid setting REQUEST_TIMEOUT (CONVERSION_FAILED)`; with `ALLOWED_ORIGINS=http://x.example.com` it stops with `ARRAY_ELEMENT_VALIDATION_FAILED`.

## How it works

- `_check_arg(...checks)` returns `(value, name) => any`. Calling it runs the checks left to right; each check's return value is the input of the next. The first failing check throws `InvalidArgument` with `fieldName` set to `name` and an `errorCode` such as `RANGE_ERROR`, `INVALID_CHOICE` or `PATTERN_MISMATCH`.
- `_default(value)` replaces `undefined`, `null`, `''`, `[]` and `{}`, so an unset variable takes the default before the other checks run.
- `_convert(fn)` returns `fn(value)` and turns any throw into `InvalidArgument` with code `CONVERSION_FAILED`. `TimeSpan.parse` alone throws a plain `Error` for a string without `:`.
- `_is_array_of(...checks)` validates every element as `name[index]` and returns the mapped array.
- `envInt` treats an empty value as unset; `envRequired` rejects an empty value with `ENV_MISSING`.
- `loggableEndpoint` prints a URL without its user name, password, query and fragment, so the settings can be logged.

The full list of checks and their error codes is in [Argument validation](../01-argument-validation.md); the environment readers are in [Process helpers](../06-process-helpers.md#environment-variables).

## Variations

- **Collect errors instead of stopping at the first.** `_try_check_arg(...checks)(value, name)` returns `[true, value]` or `[false, error]` and rethrows only errors that are not `InvalidArgument`. Run one per field and report them all.

  ```ts sample
  import { _is_email, _is_string, _min_length, _to_lower, _trim, _try_check_arg } from '@spinajs/util';

  const fields = {
    email: [_is_string(), _trim(), _to_lower(), _is_email()],
    name: [_is_string(), _trim(), _min_length(2)],
  };

  function validate(input: Record<string, unknown>) {
    const errors: Record<string, string> = {};
    const value: Record<string, unknown> = {};
    for (const [field, checks] of Object.entries(fields)) {
      const [ok, result] = _try_check_arg(...checks)(input[field], field);
      if (ok) value[field] = result;
      else errors[field] = result.errorCode;
    }
    return { value, errors };
  }

  console.log(validate({ email: ' Ann@Example.com ', name: 'A' }));
  // { value: { email: 'ann@example.com' }, errors: { name: 'LENGTH_TOO_SHORT' } }
  ```

- **Narrow a type inside a function.** `assertNonNil`, `assertString` and the other `asserts` guards check one value and narrow its type for the compiler; see [Assertions](../03-assertions.md).
- **Your own check.** A check is any `(value, name) => any` function that returns the value or throws `InvalidArgument`; see [Custom argument checks](../02-custom-argument-checks.md).

## Pitfalls

- **`_check_arg` returns `any`.** Annotate the result or cast it, as the settings object above does, or a typo in a field type goes unnoticed.
- **Checks for one type let other types through.** `_reg_match`, `_trim` and `_between` pass a value of another type unchanged. Put `_is_string()` or `_is_number()` first when the type is not already known.
- **`_to_int` uses `parseInt`.** `'8080abc'` becomes `8080`. Prefer `envInt`, which uses `Number()` and rejects it, or add `_reg_match(/^\d+$/)` before `_to_int()`.
- **`envInt` and `envBool` quote the raw value in their message.** Read a secret with `envRequired` or `envString`, which never print it.

## See also

- [Argument validation](../01-argument-validation.md)
- [Process helpers](../06-process-helpers.md)
- [TimeSpan](../05-timespan.md)
- [Endpoints in logs](../16-endpoints-in-logs.md)
