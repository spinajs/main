# @spinajs/usage

Anonymous usage ping for SpinaJS. `@spinajs/configuration` calls it once per process after the configuration resolves; apps do not call it themselves.

It sends, at most once a day per project and machine, a hashed project id and the versions of the `@spinajs/*` packages installed. Turn it off with `SPINAJS_USAGE_DISABLED=1`, `DO_NOT_TRACK=1` or `system.usage.enabled: false`.

What is sent, why, and every switch: [docs/usage](../../docs/usage/README.md).
