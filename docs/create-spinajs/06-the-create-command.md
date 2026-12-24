# The create command

`run(argv, io?)` is the whole `create-spinajs` command: the bin calls it and sets the exit code it returns. The steps it is made of are exported too, for a creator of your own.

## How it works

1. `run()` stops with code `1` when Node.js is older than 22.
2. `parseCliArgs(argv)` reads the flags. `--help` and `--version` print and return `0`.
3. `resolveOptions(args, asker, env)` completes the options. It asks questions only when it gets an `Asker`: without `--yes`, on a terminal, outside CI.
4. `scaffold(options)` writes the files.
5. `install(root, pm, runner)` installs the dependencies, unless `install` is `false`. A failure returns `1`; the files stay.
6. `initGit(root, runner)` creates the repository, unless `git` is `false`. It runs after the install, so the lock file is in the first commit. Its result never changes the exit code.
7. `nextSteps(options, dir, installed)` is printed.

`run()` never throws for a mistake of the user and never calls `process.exit()`.

## Exit codes

| Code | When |
| --- | --- |
| `0` | The app was created, or `--help` or `--version` was given |
| `1` | Node.js is too old, the install failed, or a file could not be written |
| `2` | A [`UsageError`](02-options.md#usageerror): the message and the help text go to standard error |
| `130` | A question was cancelled with Ctrl+C, Ctrl+D or the end of the input |

## `Io`

`Io` is everything `run()` uses of the process. `processIo()` gives the real one; pass your own to test a creator without a terminal, a network or git.

| Member | Type | Meaning |
| --- | --- | --- |
| `out(text)`, `err(text)` | functions | Standard output and standard error |
| `interactive` | `boolean` | Whether questions may be asked. `processIo()` uses `stdin.isTTY` and `!isCi(env)` |
| `env` | `NodeJS.ProcessEnv` | Read for `npm_config_user_agent` |
| `asker()` | returns an `Asker` | Called once, only when questions are asked |
| `runner` | `Runner` | Starts the package manager and git |

```ts sample
import { processIo, run, type Runner } from 'create-spinajs';

/** Runs the command without starting npm or git, and records what it would have started. */
export async function dryCreate(directory: string): Promise<{ code: number; commands: string[] }> {
  const commands: string[] = [];
  const runner: Runner = (command, args) => {
    commands.push([command, ...args].join(' '));
    return 0;
  };
  const code = await run([directory, '--template', 'api', '--yes'], { ...processIo(), interactive: false, runner });
  return { code, commands };
}
```

This still writes the app into `directory`.

## Steps you can call yourself

| Export | Result |
| --- | --- |
| `resolveOptions(args, asker, env)` | Complete [`CreateOptions`](02-options.md#createoptions). Pass `undefined` as `asker` to take the defaults |
| `readlineAsker(input?, output?)` | An `Asker` on a terminal: `ask(question)` and `close()`. An open question rejects with an `AbortError` when the input closes |
| `install(root, pm, runner?)` | `true` when the package manager ended with status 0 |
| `initGit(root, runner?)` | A `GitResult`, see below |
| `nextSteps(options, dir, installed)` | The text with the commands to run next |
| `isCi(env)` | `true` when `CI` is set to anything but an empty string, `0` or `false` |
| `spawnRunner` | The default `Runner`: starts a command in `cwd` and returns its status, `null` when it could not start |

| `GitResult` | When |
| --- | --- |
| `committed` | A repository with the commit `Initial commit from create-spinajs` |
| `initialized` | A repository without a commit, usually because git has no user name and email |
| `skipped` | No repository: git is missing, or the folder is inside another repository |
| `failed` | No repository: `git init` failed; git's own message is on the terminal |

A full example is in [Build your own creator](recipes/04-build-your-own-creator.md).

## Related

- [Command-line flags](01-command-line-flags.md)
- [Options and combination rules](02-options.md)
- [Scaffolding](03-scaffolding.md)
