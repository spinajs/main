# @spinajs/authz-convert

For editing this package. Behaviour and API: [docs/authz-convert/README.md](../../docs/authz-convert/README.md).
An app runs this once and ships the result, so a rule that is lost or widened without a finding becomes its live access
policy.

## Test

From `packages/authz-convert`, one file or one test:
`npx mocha --no-config --extension ts --node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm --timeout 180000 test/golden.test.ts --grep "<name>" --bail`.

- `golden.test.ts` compares whole output files with `test/fixtures/golden/<case>/expected`. `UPDATE_GOLDEN=1` rewrites
  them: read the diff, it is what every app gets.
- The same file loads the compiled config schemas of the `authn*` packages from their `lib/` by path, because
  `authz*` packages may not depend on `authn*`. Build those packages first.
- `load.test.ts` starts child processes.

## Invariants

- **Never guess.** Input with two readings goes to `Findings.refuse()`: all refusals are collected, then
  `ConversionError` is thrown and no file is written. A value a person must finish is `manual` (exit code 2). A change
  of behaviour is `warn`. Dropping a key without any finding is a bug.
- **One permission per 2.x action, never the glob `X:*`.** In 3.0 the glob also grants actions that other packages
  register on X.
- **2.x package defaults (values, arrays, grants, roles) live in `legacy.ts` only**; 2.x service names are mapped in
  `SERVICES` of `keys.ts`. The converter reads the app's own files, not the 2.x packages. What those packages added
  comes from `legacy.ts`, and it is a record of 2.0.546: do not "update" it.
- **Two array rules at once.** Reading joins arrays across files, as 2.x did (`LayerSource`). Writing targets the
  4.x loader, where an env file replaces an array, so `joinEnvArrays` writes the joined list. Composed arrays such as
  `authz.rbac.roles.*.grants` stay as the env's own part; joined, they would list the common entries twice.
- **An attribute list set in common and in an env file is refused.** 2.x joined the two lists before reading them, and
  a negation or scope in one of them narrowed the other.
- **Config files run again in child processes,** under each usual `NODE_ENV` value and otherwise in the environment
  from before the first run. A value that changes was computed at load time and is reported. The child returns its
  result through a file, because a config file may print anything.
- **Generated base names hold no dot** (`authz-generated.prod.ts`): the loader reads the part after the dot as the env.

## Where a change reaches further

- `COMPOSED_CONFIG_ARRAYS` in `@spinajs/configuration` decides which env arrays are written joined.
- Role name, permission and field glob rules come from `@spinajs/authz`; a stricter rule there changes what is refused.
- A renamed or removed key in the schemas of `authz`, `authn*` or `users` needs its line in `keys.ts`. The golden test
  validates `authz` and `authn` output only, and only the keys the fixtures use; nothing validates `users`.
- Each finding code is listed in `docs/authz-convert/05-findings-and-refusals.md`, each key in
  `docs/authz-convert/03-config-key-mapping.md`.
- No package of the repository imports this one: its users are apps that still run 2.x, through `bin.ts`. A change
  of a finding or an exit code shows up only there, so name it in the changeset.

## Old patterns

Replace them when you edit the file:

- The argument loop in `cli.ts`: `parseArgs` of `node:util`. Keep the refusals `ConversionError`, without a stack.
- The timer in `probe.ts`: the `timeout` option of `spawn`.
- `isPlain` in `values.ts`, a second name: import `isStrictPlainObject` of `@spinajs/util`.
