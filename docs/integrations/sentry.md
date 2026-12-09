# Report errors to Sentry

Load Sentry before the app, then report two kinds of errors: HTTP requests that ended in a 5xx reply, through a server middleware, and `error` log entries from everywhere else, through a log target. SpinaJS keeps answering errors itself as `application/problem+json`; Sentry only receives them.

## When to use

- The team triages production errors in Sentry.
- You want the request's route on each HTTP error, and errors of queue workers, schedules and CLI commands too.

## What you need

- Package: `@sentry/node`.
- The DSN in the environment, eg. `SENTRY_DSN`.

## Steps

1. An instrument file that initializes Sentry. Under ES modules it must load before any other module, so start the app with `--import`:

   ```ts sample title="src/instrument.ts"
   import * as Sentry from '@sentry/node';

   Sentry.init({
     dsn: process.env.SENTRY_DSN,
     environment: process.env.NODE_ENV ?? 'development',
     // Request bodies and cookies are collected by default; they can carry passwords and personal data.
     dataCollection: { httpBodies: [], cookies: false, userInfo: false },
   });
   ```

   ```sh
   node --import ./lib/instrument.js lib/index.js
   ```

2. A server middleware that reports the error behind every 5xx reply. `onAfter` sees each framework reply, error replies included, with the error that caused it.

   ```ts sample title="src/http/sentry-errors.ts"
   import { Injectable } from '@spinajs/di';
   import { IReplyContext, ServerMiddleware } from '@spinajs/http';
   import * as Sentry from '@sentry/node';

   @Injectable(ServerMiddleware)
   export class SentryErrors extends ServerMiddleware {
     constructor() {
       super();
       this.Order = 2;
     }

     public onAfter({ error, response, req, storage, path }: IReplyContext): void {
       if (error === undefined || response.statusCode < 500) {
         return;
       }
       Sentry.captureException(error, {
         tags: { route: path ?? 'unmatched', method: req.method },
         extra: { requestId: storage.requestId },
       });
     }
   }
   ```

3. A log target that sends `error` and `fatal` entries. Route to it the loggers of code outside HTTP.

   ```ts sample title="src/log/sentry-target.ts"
   import { Injectable, Singleton } from '@spinajs/di';
   import { ICommonTargetOptions, ILogEntry, LogLevel, LogTarget } from '@spinajs/log';
   import * as Sentry from '@sentry/node';

   @Singleton()
   @Injectable('SentryTarget')
   export class SentryTarget extends LogTarget<ICommonTargetOptions> {
     public write(entry: ILogEntry): void {
       if (!this.Options.enabled || entry.Level < LogLevel.Error || entry.Level === LogLevel.Security) {
         return;
       }
       const { error, message, logger } = entry.Variables;
       const tags = { logger };
       if (error instanceof Error) {
         Sentry.captureException(error, { tags, extra: { message } });
       } else {
         Sentry.captureMessage(error ? `${message}: ${error.message}` : message, { level: 'error', tags });
       }
     }

     public async forceFlush(): Promise<void> {
       await Sentry.flush(2000);
     }
   }
   ```

   ```ts
   logger: {
     targets: [
       { name: 'Console', type: 'ConsoleTarget' },
       { name: 'Sentry', type: 'SentryTarget' },
     ],
     rules: [
       { name: '*', level: 'info', target: 'Console' },
       { name: 'queue', level: 'error', target: 'Sentry' },
       { name: 'SCHEDULER', level: 'error', target: 'Sentry' },
     ],
   },
   ```

4. Import both modules in the app entry before `HttpServer` resolves and before the logger writes its first entry.

## How it works

- `Sentry.init` in a module loaded with `--import` runs before the app's modules, so Sentry's instrumentation of Node built-ins is in place when they load.
- Every reply goes through the reply pipeline, so `SentryErrors.onAfter` sees the action's errors, the error map's replies and the global error answer. A 4xx reply is a client mistake and is not reported.
- `storage.requestId` ties the Sentry event to the access log line and the problem reply of that request.
- `Log.flushAll()` on shutdown calls `forceFlush()`, which waits for Sentry to send what it holds.

## Variations

- **Traces.** Set `tracesSampleRate` in `Sentry.init`. With [`@spinajs/telemetry-otel`](../telemetry-otel/README.md) already exporting traces, keep one of the two, not both.
- **The user.** In `onAfter`, call `Sentry.setUser({ id })` from the request's principal before capturing; leave out e-mail and names unless your privacy rules allow them.
- **Less noise.** Report only errors of some classes, eg. skip `IdempotencyInFlight`, by checking `error` before capturing.

## Pitfalls

- **Double reporting.** The HTTP error handler logs each 5xx too. Route only non-HTTP loggers to `SentryTarget`, as in the rules above, or every HTTP error reaches Sentry twice.
- **Not loaded first.** Importing `instrument.ts` from `index.ts` is too late under ES modules; use `--import`.
- **Personal data.** The SDK collects request bodies, cookies and headers unless `dataCollection` says otherwise, and a log message may contain user input. Keep the `dataCollection` limits above and send ids, not names.

## See also

- [Server middlewares](../http/15-server-middlewares.md): `onAfter` and `Order`.
- [Error handling](../http/11-error-handling.md): which errors become which replies.
- [Custom log targets](../log/08-custom-targets.md).
- [Integrations](README.md).
