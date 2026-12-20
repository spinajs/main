# Anonymous usage data

Spinajs apps send one small, anonymous event a day so the maintainers know how many projects use the framework and which packages they rely on. It decides which packages get attention and which versions still need support.

## What is sent

At most once every 24 hours per project and machine, when the configuration of an app resolves, the app sends the event below. The body also carries the PostHog project key and two flags that turn off geo lookup and person profiles.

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

- The project id is a SHA-256 hash of the git `origin` URL (credentials removed). Without git it hashes the `name` of the nearest `package.json`, and without that the working directory, salted with a random value that stays on the machine and is never sent, so a user name in the path cannot be recovered from the id.
- `packages` lists only `@spinajs/*` packages found in `node_modules`. No other dependency is read.
- Never sent: file paths, host names, user names, environment variables, configuration values, source code. The collector drops the IP address and does no geo lookup.

"Anonymous" means the event holds no personal data. It does not mean the hash cannot be guessed: anyone who knows a public repository URL can hash it and compare.

## Where it goes

PostHog EU cloud (`eu.i.posthog.com`). Only the maintainers can read it.

## Turning it off

Any one of these switches it off:

| Switch | Scope |
|---|---|
| `SPINAJS_USAGE_DISABLED=1` | process |
| `DO_NOT_TRACK=1` | process (the cross-tool convention) |
| `system: { usage: { enabled: false } }` in the app config | app |
| `"disabled": true` in `usage.json` (see below) | machine |

It is also off when a CI variable is set (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `BUILDKITE`, `CIRCLECI`, `TRAVIS`, `JENKINS_URL`, `TF_BUILD`, `BITBUCKET_BUILD_NUMBER`, `TEAMCITY_VERSION`), when the app environment is `test` (`--env test`, `APP_ENV=test`, or `NODE_ENV=test` with neither of the others set), and inside a test runner that defines global `describe` and `it` (mocha, jest, vitest with `globals: true`).

`usage.json` lives in `%APPDATA%\spinajs` on Windows and in `$XDG_CONFIG_HOME/spinajs` or `~/.config/spinajs` elsewhere. It holds the machine id, the salt for the working-directory fallback, whether the notice was shown, and when each project last sent. If `usage.json` exists but cannot be parsed, nothing is sent and the file is left alone.

## Seeing what would be sent

`SPINAJS_USAGE_DEBUG=1` prints the event to stderr instead of sending it. Until a run that can send has shown the notice, a debug run prints the notice too, but does not record it: the first real send still shows it. Debug runs ignore the 24-hour limit, so every start prints the event, and they never update `lastSent`.

## Behaviour

- The first run that can send prints one line on stderr explaining the data and the opt-out.
- The request runs in the background with a 2 second timeout. It never delays startup, and every failure is silent. When the collector cannot be reached, process exit can wait up to about 2 seconds for the timeout.
- Processes that start at the same moment (cluster workers) can each send once.
- The 24-hour limit and the one-time notice live in `usage.json` in the user's home directory. A container without a persistent home starts with an empty store on every start: it prints the notice and sends once per start (a crash-looping pod sends on every restart). Set `SPINAJS_USAGE_DISABLED=1` in such images, or mount the config directory.

## Recipes

Step-by-step guides for turning the ping off at the scope you need and checking what it would send: [usage recipes](recipes/README.md).
