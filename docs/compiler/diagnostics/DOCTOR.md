# DOCTOR

**Manifest that cannot be read.** Severity: error. Reported by: `spinajs doctor`.

## What it finds

The file `--manifest` names (`app.manifest.json` by default) is missing, is not JSON, has another `manifestVersion` than this compiler writes, or fails the manifest's JSON Schema.

## Why it matters

Doctor reads the manifest, not the sources. Without it no rule runs, and the command exits with `1`.

## Example

```bash
spinajs doctor
```

in a folder where `spinajs build` has not run yet.

## Fix

```bash
spinajs build
spinajs doctor
```

When `spinajs build` wrote the file elsewhere with `--out`, name the same path in `--manifest`. After an upgrade of the framework packages, build again: an old manifest is not converted.

## Output

```text
error   DOCTOR     Cannot read manifest <app>/app.manifest.json: <reason>; run spinajs build first
```

## Related

- [`spinajs doctor`](../doctor.md): the command and its options.
- [The build command](../../cli/08-command-reference.md#build): `--out` and the rest.
- [All diagnostic codes](README.md).
