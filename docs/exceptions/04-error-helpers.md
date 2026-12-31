# Error helpers

Eight functions for a caught value of unknown type: name it in a log without its message, describe it, turn it into an `Error`, test its class across two copies of a package, read its string code or its crash flag, and search the errors that it wraps. None of them throws, whatever the value is (a Proxy, a throwing getter, `null`).

```ts
import { describeError, errorClassOf, errorCode, errorMessage, isCrash, isErrorOf, someCause, toError } from '@spinajs/exceptions';
```

## Reference

| Function | Returns |
| --- | --- |
| `errorClassOf(err)` | The class of an `Error`: its `name`, or the constructor name when `name` is the generic `'Error'` (an `Error` subclass that does not set `name`). A non-Error gives its `typeof`, and `'null'` for `null`. |
| `errorMessage(err)` | The `message` of an `Error`, a string as is, any other primitive through `String()`. Any other object gives only its tag, `[object Object]`, never its contents or its own `toString()`. An `AggregateError` without a message gives those of its errors, joined with `; `: Node reports a refused connection to a name with several addresses, `localhost` for example, this way. `'unprintable error'` when reading the value throws. |
| `describeError(err, options?)` | `options` is `DescribeErrorOptions`, `{ withClass?: boolean }`, `true` by default. `errorMessage(err)` prefixed by `errorClassOf(err)` for an `Error`: `TypeError: boom`, or `TypeError` alone for an empty message. `withClass: false` gives the message alone. A non-Error never gets a prefix. |
| `toError(err)` | `err` itself when it is an `Error`; otherwise `new Error(errorMessage(err))`. The original value is not kept, not even as `cause`. |
| `isErrorOf(err, Class)` | `true` when `err instanceof Class`, or when a class named like `Class` sits on `err`'s prototype chain. |
| `errorCode(err)` | The `code` of an object when it is a string (`ENOTFOUND` of a Node system error), otherwise `undefined`; a throwing getter gives `undefined` |
| `someCause(err, test)` | `true` when `test` accepts `err` or an error that it wraps, along `inner` / `cause`, five errors at most. `test` gets the error as a `Record<string, unknown>`. |
| `isCrash(err)` | `true` for an object or function with `crash: true`, the crash contract of the durable fault model: a dead process, which writes and settles nothing. Narrows to `{ readonly crash: true }` |

## Important behaviour

- `errorClassOf` is the one to log where the message may echo a secret, such as the credential that made a strategy throw.
- `describeError` has two formats on purpose: `Name: message` (the default) for logs and fault reasons, the message alone (`withClass: false`, or `errorMessage`) for text that already names the failure.
- `isErrorOf` matches by class name the way the `@spinajs/http` error mapping does, so an error thrown by a second copy of a package matches the class imported from the first. It matches subclasses, also across copies. It does not match on an `err.name` field: a plain `Error` whose `name` is set to `'InvalidOption'` is not an `InvalidOption`.
- Two unrelated classes with the same name match each other in `isErrorOf`. A minifier that renames classes breaks the name match; `instanceof` still works within one copy.

## Patterns and antipatterns

```ts
// Don't: the message of a refused credential can reach the log
log.warn({ error: (err as Error).message }, 'login failed');

// Do: log the class only
log.warn({ errorClass: errorClassOf(err) }, 'login failed');

// Don't: false for an InvalidOption thrown by the other build of the package
if (err instanceof InvalidOption) throw err;

// Do
if (isErrorOf(err, InvalidOption)) throw err;

// Don't: a database driver wraps the native error, which holds the code
if (errorCode(err) === '40P01') return retry();

// Do
if (someCause(err, (e) => e.code === '40P01')) return retry();
```

## Related

- [Log and test caught errors of unknown type](recipes/05-handle-unknown-errors.md): the helpers in a job runner.
- [Exception classes](01-exception-classes.md): the classes to test with `isErrorOf`.
- [HTTP error mapping](03-http-error-mapping.md): the other place that matches a class by name.
