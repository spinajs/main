# Log and test caught errors of unknown type

A `catch (err)` gives you `unknown`: an `Error`, a string, `null`, a plain object, or a Proxy with throwing getters. The helpers of `@spinajs/exceptions` describe such a value for a log, turn it into an `Error`, and test its class even across two installed copies of a package. None of them throws.

## When to use

- A generic runner (jobs, queue consumers, plugin hooks) catches whatever user code throws and must log it.
- A log line must not carry an error message that can echo a secret, such as the token a login strategy refused.
- An `instanceof` check fails because the error comes from another copy of a package (its CommonJS and ESM builds, or two versions in `node_modules`).

## What you need

- Packages: `@spinajs/exceptions`.

## Steps

1. Log with `describeError(err)` for `Class: message`, or with `errorClassOf(err)` alone where the message may hold a secret.
2. Test a class with `isErrorOf(err, Class)` instead of `instanceof` where the error may come from another copy.
3. Pass the value on as a real `Error` with `toError(err)`, for example to reject a promise or as the `inner` of your own exception.

```ts sample
import { describeError, errorClassOf, InvalidOption, isErrorOf, toError } from '@spinajs/exceptions';

type Job = () => Promise<void>;

interface JobResult {
  name: string;
  ok: boolean;
  errorClass?: string;
}

export async function runJob(name: string, job: Job): Promise<JobResult> {
  try {
    await job();
    return { name, ok: true };
  } catch (err) {
    // A configuration fault fails every run: stop the worker instead of retrying.
    if (isErrorOf(err, InvalidOption)) {
      throw err;
    }

    console.warn(`job ${name} failed: ${describeError(err)}`);
    return { name, ok: false, errorClass: errorClassOf(err) };
  }
}

// A callback API may pass anything as its error; promise rejections should be Errors.
export function readLegacySetting(read: (done: (err: unknown, value?: string) => void) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    read((err, value) => (err !== null && err !== undefined ? reject(toError(err)) : resolve(value ?? '')));
  });
}

async function main() {
  console.log(await runJob('reindex', async () => {
    throw new TypeError('index is not a function');
  }));
  // job reindex failed: TypeError: index is not a function
  // { name: 'reindex', ok: false, errorClass: 'TypeError' }

  console.log(await runJob('sync', async () => {
    throw 'remote timed out';
  }));
  // job sync failed: remote timed out
  // { name: 'sync', ok: false, errorClass: 'string' }

  console.log(await runJob('notify', async () => {
    throw { status: 502, token: 'secret' };
  }));
  // job notify failed: [object Object]
  // { name: 'notify', ok: false, errorClass: 'object' }
}

void main();
```

## How it works

| Function | Gives |
| --- | --- |
| `errorClassOf(err)` | The error's `name`, or its constructor name when `name` is the generic `'Error'`. A non-Error gives its `typeof`; `null` gives `'null'`. |
| `errorMessage(err)` | The `message` of an `Error`, a string as is, another primitive through `String()`. Any other object gives only its tag, `[object Object]`, never its contents. |
| `describeError(err, { withClass? })` | `Class: message` for an `Error` (`Class` alone for an empty message); `withClass: false` gives the message only. A non-Error gets no prefix. |
| `toError(err)` | `err` when it is an `Error`, otherwise `new Error(errorMessage(err))`. The original value is not kept. |
| `isErrorOf(err, Class)` | `true` for `err instanceof Class`, or when a class named like `Class` is on `err`'s prototype chain. |

Every read is guarded: a value whose getters throw gives `'Error'` or `'unprintable error'` instead of a new exception in your `catch`.

See [Error helpers](../04-error-helpers.md).

## Variations

- **Log a login failure without its message.** `log.warn({ errorClass: errorClassOf(err) }, 'login failed')` records which check failed, never the credential the message may quote.
- **Message only.** Where the text already names the failure, `describeError(err, { withClass: false })` (or `errorMessage(err)`) drops the class prefix: `cannot send mail: connection refused`.

## Pitfalls

- **`isErrorOf` matches by name.** Two unrelated classes with the same name match each other, and a minifier that renames classes breaks the match.
- **`isErrorOf` ignores a bare `name` field.** A plain `Error` whose `name` is set to `'InvalidOption'` is not an `InvalidOption`; the class on the prototype chain decides.
- **`toError` drops a non-Error value.** Log the original first when you need its fields.
- **Do not log `errorMessage` of objects to learn their contents.** It prints `[object Object]` on purpose; read the fields you need explicitly.

## See also

- [Error helpers](../04-error-helpers.md)
- [Throw an exception that answers the right HTTP status](01-throw-the-right-exception.md)
- [`@spinajs/log`](../../log/README.md)
