# Create a project without questions

Create a SpinaJS application from a CI job, a setup script or your own Node.js tool. `create-spinajs` asks nothing when told so or when no one can answer, and its exit code tells a usage mistake from a failed install.

## When to use

- A CI job checks that a freshly created application still builds, passes `spinajs doctor` and tests green.
- A setup script or a platform template creates services with the same settings every time.
- A Node.js tool creates applications and must capture the creator's output.

## What you need

- Node.js 22 or later.
- `create-spinajs` from the registry (`npm create spinajs@latest`), or its bin built in a checkout (see [Run from a checkout](01-create-an-api-project.md#variations)).

## Steps

1. Give every value you care about as a flag and add `--yes`. Each value without a flag takes its default:

| Value | Flag | Default |
| --- | --- | --- |
| Directory | the positional argument | `spinajs-app` |
| Template | `--template`, `-t` | `api` |
| Database | `--db` | `none` for `api` |
| Package manager | `--pm` | the one running the command, else `npm` |
| Install | `--no-install` | install |
| Git repository | `--no-git` | create it and commit |

```bash
npm create spinajs@latest orders-api -- --yes --pm npm --no-git
```

2. In CI, `--yes` is optional. The creator also asks nothing when standard input is not a terminal, or when `CI` is set to anything but an empty string, `0` or `false`. Keep `--yes` anyway: the command then behaves the same on a developer machine.

3. Branch on the exit code.

| Code | Meaning | Causes |
| --- | --- | --- |
| `0` | Created | `--help` and `--version` also exit with `0` |
| `1` | Failed | Node.js older than 22; a template layer missing (`api-orm`, `full`); the install failed, the files stay in place; any other error |
| `2` | Usage error | An unknown flag or value; two directories; `--git` with `--no-git`; a template and database that do not fit; a directory that is not empty. The message is followed by the help text on stderr |
| `130` | Cancelled | Ctrl+C or Ctrl+D at a question; only in an interactive run |

4. Put it together in a smoke job: create into a fresh directory, then run the generated loop.

```bash
set -u
work=$(mktemp -d)

npm create spinajs@latest "$work/smoke-app" -- --yes --pm npm --no-git
status=$?
if [ "$status" -eq 2 ]; then
  echo "create-spinajs rejected the command line" >&2
  exit 2
elif [ "$status" -ne 0 ]; then
  echo "create-spinajs failed with $status; the files are in $work/smoke-app" >&2
  exit 1
fi

cd "$work/smoke-app"
npm run build
npm run doctor
npm run test
```

5. From Node.js, call `run()` with your own `Io`. `run()` is what the bin calls; it returns the exit code instead of setting it. Replace `out` and `err` to capture the messages, and set `interactive: false` so no question is asked.

```ts sample
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processIo, run } from 'create-spinajs';
import type { Io } from 'create-spinajs';

async function createService(name: string): Promise<string> {
  const directory = join(mkdtempSync(join(tmpdir(), 'services-')), name);
  const log: string[] = [];
  const io: Io = {
    ...processIo(),
    interactive: false,
    out: (text) => void log.push(text),
    err: (text) => void log.push(text),
  };

  const code = await run([directory, '--template', 'api', '--pm', 'npm', '--no-git'], io);
  if (code !== 0) {
    throw new Error(`create-spinajs exited with ${code}:\n${log.join('')}`);
  }
  return directory;
}

createService('billing-api').then((directory) => console.log(`Created ${directory}`));
```

## How it works

The bin runs `run(process.argv.slice(2), processIo())`. `processIo()` writes to `process.stdout` and `process.stderr`, and sets `interactive` to `true` only when standard input is a terminal and `isCi(process.env)` is `false`. Without `--yes` and with `interactive: true`, `run()` opens a readline question for each value no flag gave; otherwise `resolveOptions()` fills every missing value with its default. The package manager default comes from `npm_config_user_agent` in `Io.env`, which `npm create`, `pnpm create` and `yarn create` set. See [Command-line flags](../01-command-line-flags.md) and [Options and combination rules](../02-options.md).

## Variations

- **Fake the install and git.** `Io.runner` runs `npm install` and the git commands. A `Runner` returns the exit status, or `null` when the command could not start. Pass one that returns `0` to create the files without touching the network, or one that records the calls in a test of your tooling.

```ts sample
import { processIo, run } from 'create-spinajs';
import type { Io, Runner } from 'create-spinajs';

const calls: string[] = [];
const runner: Runner = (command, args) => {
  calls.push([command, ...args].join(' '));
  return command === 'git' && args[0] === 'rev-parse' ? 1 : 0;
};
const io: Io = { ...processIo(), interactive: false, runner };

run(['inventory-api', '--pm', 'pnpm'], io).then((code) => {
  // pnpm install, git --version, git rev-parse --is-inside-work-tree, git init -q, git add -A, git commit ...
  console.log(code, calls);
});
```

- **Print the version a pipeline will pin.** `npm create spinajs@latest -- --version` prints the creator's version, which is also the version of every `@spinajs/*` package in the generated `package.json`.

## Pitfalls

- **A second run into the same directory.** The directory must be new or empty, or the run stops with exit code `2`. Create into a fresh temporary directory per job.
- **`CI=false` is not CI.** `0`, `false` and an empty value turn CI detection off. With a terminal attached, the questions come back; `--yes` avoids that.
- **Install output is not in `Io.out`.** The package manager and git write to the inherited terminal, not through `Io`. Only the creator's own messages reach `out` and `err`.
- **Creating inside a repository.** A directory inside a CI checkout is inside a git work tree, so git is skipped with "No git repository created". Pass `--no-git` there, or create outside the checkout.
- **A bad value fails even with `--yes`.** `--yes` skips questions, not checks: `--template api --db postgres` still exits with `2`.

## See also

- [Create a new API project](01-create-an-api-project.md)
- [Build your own project creator](04-build-your-own-creator.md)
- [Command-line flags](../01-command-line-flags.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
