# AUTHZ011

**Policy IR file that is not valid.** Severity: warning. Reported by: `spinajs build`.

## What it finds

A policy IR file that cannot be read or is not a valid policy IR: not JSON, not IR-shaped, failing `validateIR`, or `@spinajs/authz-ir` is not installed. The file is left out of the manifest; the message says what is wrong with it.

## Why it matters

The manifest then has no policy, as with [AUTHZ010](AUTHZ010.md), although a file is there. A hand-edited or truncated `authz.ir.json` is the usual cause. See [The policy IR](../../authz-ir/01-the-ir.md).

## Example

`authz.ir.json` in the application root holds:

```json
{}
```

## Fix

Write the file again with the compiler, and build:

```sh
npx spinajs authz:compile
npx spinajs build
```

When the message says `@spinajs/authz-ir` is not installed, add it to the app's dependencies.

## Output

```text
warning AUTHZ011 - authz.ir.json is not in the manifest: not a policy IR
```

## Related

- [AUTHZ010](AUTHZ010.md): the policy IR file is missing.
- [The policy IR](../../authz-ir/01-the-ir.md).
- [All diagnostic codes](README.md).
