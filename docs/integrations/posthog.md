# Track product events with PostHog

Keep one PostHog client in a SpinaJS service, capture events from controllers and queue jobs, and flush the buffered events on shutdown.

> [!NOTE]
> This is product analytics of your app: events about your users that you send to your PostHog project. It is unrelated to the anonymous usage event SpinaJS itself sends about the framework; that one is described, and turned off, in [Anonymous usage data](../usage/README.md).

## When to use

- Product and growth teams read funnels and feature use in PostHog.
- You want server-side events (a paid invoice, a finished export) that a browser script cannot see or could block.

## What you need

- Package: `posthog-node`.
- The project API key and host in the configuration:

  ```ts
  export default {
    posthog: { apiKey: process.env.POSTHOG_API_KEY, host: 'https://eu.i.posthog.com' },
  };
  ```

## Steps

1. A service that owns the client. `capture` only buffers; `dispose()` sends what is left.

   ```ts sample title="src/services/analytics.ts"
   import { Config } from '@spinajs/configuration';
   import { Singleton, SyncService } from '@spinajs/di';
   import { PostHog } from 'posthog-node';

   @Singleton()
   export class Analytics extends SyncService {
     @Config('posthog.apiKey')
     protected ApiKey: string;

     @Config('posthog.host')
     protected Host: string;

     protected Client: PostHog;

     public resolve(): void {
       this.Client = new PostHog(this.ApiKey, { host: this.Host });
       super.resolve();
     }

     public capture(userId: string, event: string, properties?: Record<string, unknown>): void {
       this.Client.capture({ distinctId: userId, event, properties });
     }

     public async dispose(): Promise<void> {
       await this.Client.shutdown();
     }
   }
   ```

2. Capture from a controller.

   ```ts sample title="src/controllers/exports.ts"
   import type { Principal } from '@spinajs/authz';
   import { CurrentPrincipal, IsAuthenticated } from '@spinajs/authz-http';
   import { Autoinject } from '@spinajs/di';
   import { BaseController, BasePath, Ok, Param, Policy, Post } from '@spinajs/http';
   import { Analytics } from '../services/analytics.js';

   @BasePath('reports')
   export class ReportsController extends BaseController {
     @Autoinject()
     protected Analytics: Analytics;

     @Post(':id/export')
     @Policy(IsAuthenticated)
     public async export(@CurrentPrincipal() caller: Principal, @Param() id: number) {
       this.Analytics.capture(caller.id, 'report exported', { reportId: id });
       return new Ok({ queued: true });
     }
   }
   ```

   The principal's id is the `distinctId`; pass the same id to `posthog.identify()` in the frontend, so both sides' events land on one person.

3. Capture from a queue job, where no browser is involved.

   ```ts sample title="src/jobs/generate-export.ts"
   import { Autoinject } from '@spinajs/di';
   import { Job, JobProgressCallback, QueueJob } from '@spinajs/queue';
   import { Analytics } from '../services/analytics.js';

   @Job()
   export class GenerateExport extends QueueJob {
     @Autoinject()
     protected Analytics: Analytics;

     public UserId: string;
     public ReportId: number;

     public async execute(progress: JobProgressCallback) {
       await progress(100, { phase: 'done', message: `report ${this.ReportId}` });
       this.Analytics.capture(this.UserId, 'export finished', { reportId: this.ReportId });
       return { reportId: this.ReportId };
     }
   }
   ```

## How it works

- `posthog-node` batches events in memory and sends them in the background; `capture` never waits for the network.
- `DI.dispose()` on shutdown calls `dispose()` on cached services, and `shutdown()` sends the events still buffered.
- The job resolves `Analytics` from the container like the controller, so both share one client and one buffer.

## Variations

- **Feature flags.** `this.Client.isFeatureEnabled('new-export', userId)` reads a flag; wrap it in a method of `Analytics`.
- **Short-lived processes.** In a CLI command or a serverless handler, add a `flush()` method to `Analytics` that awaits `this.Client.flush()` and call it before the process ends, or create the client with `flushAt: 1`.
- **No events in tests.** Register a subclass of `Analytics` whose `capture` records calls, with `DI.register(FakeAnalytics).as(Analytics)`.

## Pitfalls

- **Personal data.** Send ids, not e-mail addresses or names, unless your privacy policy covers them.
- **Lost events on a hard kill.** Events still in the buffer are lost when the process is killed without `DI.dispose()`; handle `SIGTERM` and dispose the container.

## See also

- [Service lifecycle](../di/10-service-lifecycle.md).
- [Events and jobs](../queue/01-events-and-jobs.md).
- [Anonymous usage data](../usage/README.md).
- [Integrations](README.md).
