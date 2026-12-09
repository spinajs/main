# AUTHZ010

**Policy IR missing.** Severity: info. Reported by: `spinajs build`.

## What it finds

An app manifest with an `authz` section (routes with `@Access`, access-resource models) but no policy IR, because the policy IR file (`authz.ir.json`, or the `--authz-ir` path) does not exist.

## Why it matters

The policy IR is the compiled policy of the app. `spinajs build` copies its canonical text and SHA-256 into the manifest's `authz` section (`ir` and `policyHash`), and `spinajs authz:verify` and `authz:export` read the file. Without it the manifest carries no policy. See [Policy versions](../../authz-orm/09-policy-versions.md).

## Example

An app with an access-resource model and an `@Access` route, built with no `authz.ir.json` beside its `package.json`.

## Fix

Compile the policy, commit the file, and build again:

```sh
npx spinajs authz:compile
npx spinajs build
```

`spinajs authz:compile` comes from `@spinajs/authz-orm` and writes `authz.ir.json` in the application root. It boots the authz domain as the app does, so it needs the app's configuration, its database included.

## Output

```text
info AUTHZ010 - policy IR not in manifest: run `spinajs authz:compile` and commit authz.ir.json
```

## Related

- [AUTHZ011](AUTHZ011.md): a policy IR file that is not valid.
- [The policy IR](../../authz-ir/01-the-ir.md).
- [All diagnostic codes](README.md).
