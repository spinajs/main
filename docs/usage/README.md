# `@spinajs/usage`

Anonymous usage data: SpinaJS apps send one small event a day so the maintainers know how many projects use the framework and which packages they rely on. It decides which packages get attention and which versions still need support. Set `SPINAJS_USAGE_DISABLED=1` to [turn it off](#turning-it-off).

## What is sent

At most once every 24 hours per project and machine, when the configuration of an app resolves, the app sends the event below. The body also carries the PostHog project key (`api_key`) and the flags `$geoip_disable: true` and `$process_person_profile: false`. [See what your app would send](recipes/02-see-what-would-be-sent.md) has every field.

> [!NOTE]
> The app does not have to serve anything. Every Node.js process that resolves `FrameworkConfiguration` counts as a start: a CLI command, a cron job, a worker, a one-off script or a tool that only reads the configuration. A script that runs outside a git repository and without a `package.json` counts as a project of its own for each folder it runs in. Set `SPINAJS_USAGE_DISABLED=1` for the processes that must not contact an outside service. The browser build never sends.

```json
{
  "event": "spinajs_app_start",
  "distinct_id": "<sha256 of the project's git remote>",
  "properties": {
    "machineId": "<random UUID made on first run>",
    "packages": { "@spinajs/orm": "4.0.3", "@spinajs/http": "4.0.3" },
    "node": 22,
    "platform": "linux",
    "arch": "x64",
    "env": "production"
  }
}
```

- The project id is a SHA-256 hash of the git `origin` URL, reduced to `host/org/repo`. Without a remote that is a URL it hashes the `name` of the nearest `package.json`, and without that the working directory, salted with a random value that stays on the machine and is never sent, so a user name in the path cannot be recovered from the id.
- `packages` lists the name and version of every folder in `node_modules/@spinajs`, from the working directory up to the root of the drive. No other dependency is read. A package of your own that is linked into that scope is listed too.
- Never sent: file paths, host names, user names, environment variables, configuration values, source code. The event carries no IP address, but like any HTTPS request it reaches the collector from one; `$geoip_disable` asks the collector not to look up where that address is.

"Anonymous" means the event holds no personal data. It does not mean the hash cannot be guessed: anyone who knows a public repository URL can hash it and compare.

## Where it goes

One HTTPS `POST` to `https://eu.i.posthog.com/i/v0/e/`, the PostHog EU cloud. The project key in the package can only write events. The request has no other headers than its content type and length.

## Turning it off

Any one of these switches it off. With a switch on there is no notice, no `git` call, no package scan, no file written and no request:

| Switch | Scope |
|---|---|
| `SPINAJS_USAGE_DISABLED=1` | process |
| `DO_NOT_TRACK=1` | process (the cross-tool convention) |
| `system: { usage: { enabled: false } }` in the app config | app |
| `"disabled": true` in `usage.json` (see below) | machine |

It is also off when a CI variable is set (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `BUILDKITE`, `CIRCLECI`, `TRAVIS`, `JENKINS_URL`, `TF_BUILD`, `BITBUCKET_BUILD_NUMBER`, `TEAMCITY_VERSION`), when the app environment is `test` (`--env test`, `APP_ENV=test`, or `NODE_ENV=test` with neither of the others set), inside a test runner that defines global `describe` and `it` (mocha, jest, vitest with `globals: true`), and for `spinajs upgrade`, which does not load the app config and so cannot read its switch.

`usage.json` lives in `%APPDATA%\spinajs` on Windows and in `$XDG_CONFIG_HOME/spinajs` or `~/.config/spinajs` elsewhere. It holds the machine id, the salt for the working-directory fallback, whether the notice was shown, and when each project last sent. If `usage.json` exists but cannot be parsed, nothing is sent and the file is left alone. If it cannot be written, nothing is sent either.

How each switch reads its value, and which one fits a container, a machine or one app: [Turn off usage data](recipes/01-turn-off-usage-data.md).

## Seeing what would be sent

`SPINAJS_USAGE_DEBUG=1` prints the event to stderr instead of sending it. Until a run that can send has shown the notice, a debug run prints the notice too, but does not record it: the first real send still shows it. Debug runs ignore the 24-hour limit, so every start prints the event, and they never update `lastSent`.

## Behaviour

- What it does on the machine: reads `usage.json`, runs `git config --get remote.origin.url` in the working directory (1 second timeout), reads the `package.json` files named above, and writes `usage.json`. The time of the send is stored before the request, so a failed send is not repeated for 24 hours.
- The first run that can send prints one line on stderr explaining the data and the opt-out.
- The request runs in the background with a 2 second timeout. It never delays startup, and every failure is silent. When the collector cannot be reached, process exit can wait up to about 2 seconds for the timeout.
- Processes that start at the same moment (cluster workers) can each send once.
- The 24-hour limit and the one-time notice live in `usage.json` in the user's home directory. A container without a persistent home starts with an empty store on every start: it prints the notice and sends once per start (a crash-looping pod sends on every restart). Set `SPINAJS_USAGE_DISABLED=1` in such images, or mount the config directory.

## API

Apps never call this package: `FrameworkConfiguration` of `@spinajs/configuration` does, at the end of its resolve. The exports are for tools and tests that check the ping.

| Export | What it does |
| --- | --- |
| `runUsage(options, overrides?)` | One full pass: switches, notice, event, send. Resolves to a `UsageOutcome`: `'skipped'`, `'printed'` (debug), `'sent'` (the collector answered 2xx) or `'failed'`. |
| `reportUsage(options, overrides?)` | Starts `runUsage()` in the background. Only the first call in a process does anything; it never throws and returns nothing. |
| `UsageOptions` | `cwd`, `enabled` (`system.usage.enabled`), `environment` (`dev`, `prod`, `test` or another name), `env` (the variables the switches read) |
| `UsageDeps` | What `overrides` can replace: `store`, `git` (a `GitRunner`), `transport` (a `Transport`), `stderr`, `now`, `testRunner`, `projectKey`, `packagesRoot` |
| `UsageStore`, `UsageState` | Reads and writes `usage.json` in the folder you pass; the content of the file |
| `defaultStoreDir(env, platform, home)` | The folder the ping uses |
| `USAGE_NOTICE` | The text of the notice |

> [!WARNING]
> `runUsage()` without a `transport` override sends a real event. In a test or a pipeline always pass a `transport` and a `store` of your own, as [Test the opt-out in your pipeline](recipes/02-see-what-would-be-sent.md#variations) does.

## Recipes

Step-by-step guides for turning the ping off at the scope you need and checking what it would send: [usage recipes](recipes/README.md).
