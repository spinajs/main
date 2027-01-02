# Build your own project creator

Ship a creator for your team that starts from the SpinaJS `api` template and adds your own defaults and files. `create-spinajs` exports each step of its own command, so your creator reuses the flags, the questions, the template and the install, and changes only what differs.

## When to use

- Every new service in your team gets the same package manager, extra scripts or extra files.
- You want `npm create <your-name>` to produce a SpinaJS app that already follows your conventions.

## What you need

- Packages: `create-spinajs` as a dependency of your creator package. It is ESM only: your creator must be ESM too.
- Node.js 24.11 or later.

## Steps

1. Parse the command line with `parseCliArgs()`. It throws `UsageError` for an unknown flag or value; `HELP_TEXT` is the matching usage text.
2. Fix the values your team does not choose. Set them on the parsed arguments before `resolveOptions()`: a value that is set is never asked.
3. Call `resolveOptions(args, asker, env)`. With an `Asker` it asks for every missing value; with `undefined` it takes the defaults. Close the asker when it is done.
4. Call `scaffold(options)`. It writes the template files, `.env` and `package.json`, and nothing else.
5. Change the generated `package.json` through `appPackageJson()`: build the object again, change it, write it over the file. Add your own files next to it.
6. Run `install()` and then `initGit()` yourself, in that order, so the lock file is in the first commit. Print `nextSteps()`.

```ts sample
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  appName,
  appPackageJson,
  HELP_TEXT,
  initGit,
  install,
  isCi,
  nextSteps,
  ownVersion,
  parseCliArgs,
  readlineAsker,
  resolveOptions,
  scaffold,
  UsageError,
} from 'create-spinajs';
import type { CreateOptions } from 'create-spinajs';

async function createShopService(argv: string[]): Promise<number> {
  const args = parseCliArgs(argv);
  if (args.help) {
    console.log(HELP_TEXT);
    return 0;
  }

  const asker = args.yes || !process.stdin.isTTY || isCi(process.env) ? undefined : readlineAsker();
  let options: CreateOptions;
  try {
    // Every service starts from the api template; the pnpm default can still be overridden with --pm.
    options = await resolveOptions({ ...args, template: 'api', pm: args.pm ?? 'pnpm' }, asker, process.env);
  } finally {
    asker?.close();
  }

  const { root } = scaffold(options);

  const pkg = appPackageJson(options, ownVersion(), appName(root));
  pkg.scripts['doctor:ci'] = 'spinajs doctor --format github --fail-on warning';
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(join(root, '.nvmrc'), '22\n');

  if (options.install && !install(root, options.pm)) {
    console.error(`Install failed. The files are in ${root}.`);
    return 1;
  }
  if (options.git) {
    console.log(`git: ${initGit(root)}`);
  }
  console.log(nextSteps(options, relative(process.cwd(), root) || '.', options.install));
  return 0;
}

createShopService(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\n${HELP_TEXT}`);
      process.exitCode = 2;
    } else if (error instanceof Error && error.name === 'AbortError') {
      console.error('Cancelled.');
      process.exitCode = 130;
    } else {
      console.error(error);
      process.exitCode = 1;
    }
  },
);
```

7. Publish it as `create-<name>` with this file as its `bin`, so `npm create <name>` runs it. The template files come from the installed `create-spinajs` package: `scaffold()` reads them from `TEMPLATES_ROOT` inside it.

## How it works

The `create-spinajs` bin is `run()`. After the Node.js, `--help` and `--version` checks, `run()` makes these calls in this order: `parseCliArgs()`, `resolveOptions()`, `scaffold()`, `install()`, `initGit()`, `nextSteps()`. Each one is exported, so a creator can put its own step between two of them. `resolveOptions()` checks the template and database pair with `checkCombination()`, so a forced `template: 'api'` turns `--db postgres` into a `UsageError`. `appPackageJson()` is pure: called with the same options and version, it returns the same object `scaffold()` wrote. See [Scaffolding](../03-scaffolding.md) and [Generated `package.json`](../04-generated-package-json.md).

## Variations

- **Keep `create-spinajs`'s own exit codes and messages.** When you only add files, call `run(argv)` first and change the app after a `0`. `run()` installs and commits before you get control, so files you add then are not in the first commit.
- **Your own questions.** An `Asker` has `ask(question)` and `close()`. Pass the same `readlineAsker()` to your own questions before you close it, so one readline interface serves all of them.
- **Your own template files.** `scaffold()` takes no template directory. Write your files after `scaffold()`; a file at the same path replaces the template's.

## Pitfalls

- **Editing `package.json` as text.** Build the object with `appPackageJson()`, change the object and write it whole, as step 5 does.
- **An asker in CI.** `readlineAsker()` waits on standard input. Create it only when standard input is a terminal and `isCi()` is `false`, as `run()` does.
- **A hard-coded version.** Pass `ownVersion()` to `appPackageJson()`. The templates match the `@spinajs/*` release of the installed `create-spinajs`.
- **Calling `scaffold()` without `resolveOptions()`.** `scaffold()` does not call `checkCombination()`. With a hand-built `CreateOptions`, call it first.

## See also

- [Scaffolding](../03-scaffolding.md)
- [Generated `package.json`](../04-generated-package-json.md)
- [Options and combination rules](../02-options.md)
- [Create a project without questions](02-create-a-project-without-questions.md)
