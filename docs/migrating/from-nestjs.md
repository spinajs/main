# Migrating from NestJS

Most NestJS building blocks have a SpinaJS counterpart with a similar shape: decorated controllers, injected services, guards, interceptors and pipes. The largest difference is that SpinaJS has no modules: every class registers in one container when its file is imported, and configuration picks implementations. Move a NestJS app feature by feature, starting with the services, then the controllers that use them.

## Concept map

| NestJS | SpinaJS |
| --- | --- |
| `@Module({ providers, controllers })` | No module classes. A class registers in the one `DI` container when its file is imported; configuration picks implementations |
| `@Injectable()` | `@Injectable()`; lifetimes `@Singleton()` (the default), `@NewInstance()`, `@PerChildInstance()` |
| Constructor injection | `@Autoinject()` on a property, or `@Inject(...types)` on the class for constructor arguments |
| `@Controller('users')` | A class extending `BaseController` with `@BasePath('users')`, and `@Get`, `@Post`, … on its methods |
| `@Param()`, `@Query()`, `@Body()` | The same names. `@Param()` and `@Query()` read the field named like the parameter; a single `@Body()` gets the whole body |
| Guards, `@UseGuards()` | `@Policy` with a `BasePolicy` class; `@Access` from `@spinajs/authz-http`; `Authenticated` from `@spinajs/authn-http` |
| Pipes, `ParseIntPipe`, `ValidationPipe` | Arguments converted to their declared types and validated from the types and JSDoc tags; hydrators for custom formats |
| Interceptors | A `RouteMiddleware` with `onBefore`, `onAfter` or `onAround` |
| Middleware | A `ServerMiddleware`, placed by its `Order` |
| Exception filters | `@OnError` on a controller or route, `@HandleException` to map an error class to a response |
| `ConfigService.get()` | `@Config('key')` on a property, `cfg('key')` in code |
| `@nestjs/schedule` | `@spinajs/scheduler`: `@Schedule(name, { cron })` on a `ScheduledTask` |
| `@nestjs/bull`, `@nestjs/bullmq` | `@spinajs/queue`: `@Job()` classes, `emit()`, `QueueService.consume()` |
| `@nestjs/swagger` | `@spinajs/http-swagger`: an OpenAPI document and Swagger UI built from the loaded controllers |

## Before and after

A NestJS controller with a guard and a pipe:

```ts
// src/users/users.controller.ts (NestJS)
@Controller('users')
@UseGuards(AuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get(':id')
  async get(@Param('id', ParseIntPipe) id: number) {
    const user = await this.users.find(id);
    if (!user) throw new NotFoundException(`user ${id} not found`);
    return user;
  }
}
```

The SpinaJS controller. The service is injected into a property, the policy replaces the guard, and the parameter's schema replaces the pipe:

```ts sample
// src/controllers/users.ts (SpinaJS)
import { Authenticated } from '@spinajs/authn-http';
import { Autoinject, Injectable } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { BaseController, BasePath, Get, Ok, Param, Policy } from '@spinajs/http';

interface User {
  id: number;
  name: string;
}

@Injectable()
export class UsersService {
  public async find(id: number): Promise<User | undefined> {
    return id === 1 ? { id, name: 'Ada' } : undefined;
  }
}

@BasePath('users')
@Policy(Authenticated)
export class UsersController extends BaseController {
  @Autoinject()
  protected Users: UsersService;

  @Get(':id')
  public async get(@Param({ type: 'integer', minimum: 1 }) id: number) {
    const user = await this.Users.find(id);
    if (!user) throw new ResourceNotFound(`user ${id} not found`);
    return new Ok(user);
  }
}
```

An `id` that is no positive integer answers 400 before the method runs, as `ParseIntPipe` does. A plain `@Param() id: number` checks only that the value is numeric (`7.5` passes). The thrown `ResourceNotFound` is the `NotFoundException` of NestJS: the 404 is an `application/problem+json` body. Nothing lists `UsersService` in a module: importing the file registers it.

## Background work

A nightly task and a queued job:

```ts sample title="src/schedules/nightly-report.ts"
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';

@Schedule('nightly-report', { cron: '0 2 * * *', overlap: 'skip' })
export class NightlyReport extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const rows = await ctx.step('collect', async () => 120);
    await ctx.step('send', async () => undefined);
    return { rows };
  }
}
```

```ts sample title="src/jobs/build-report.ts"
import { Job, JobProgressCallback, QueueJob } from '@spinajs/queue';

@Job()
export class BuildReport extends QueueJob {
  public ReportId: number;

  public async execute(progress: JobProgressCallback) {
    await progress(50, { phase: 'render', message: `report ${this.ReportId}` });
    return { file: `reports/${this.ReportId}.pdf` };
  }
}
```

- A scheduled run is tracked: its steps, progress and result are stored in the app's database.
- By default one replica runs each occurrence (`runOn: 'all'` runs it on every replica). The claim happens in the app's database, so the scheduler needs no Redis and no broker.
- A job goes through the transport named in `queue.connections`: AMQP, SQS or STOMP. The default transport drops every message; an in-process one is [a short class of your own](../queue/04-transports.md#transport-custom-implementation). Emit it with `await BuildReport.emit({ ReportId: 7 })`, run it in a worker with `QueueService.consume(BuildReport)`; its status, progress and result are stored.

## What has no direct equivalent

> [!WARNING]
> **Plan for these.**
>
> - **Module boundaries.** There are no modules to hide providers in. Every registration is visible to the whole app, and a child container inherits everything from its parent. Keep boundaries with folders and exported names, and override an implementation for one scope with a child container.
> - **Request-scoped providers.** No lifetime is per request. Per-request data lives in `req.storage`; services deep in the call stack read the same object with `DI.resolve(AsyncLocalStorage).getStore()` while the action runs.

## See also

- [Dependency injection](../di/README.md): [lifetimes](../di/04-lifetimes.md) and [child containers](../di/05-child-containers.md).
- [Controllers and routing](../http/02-controllers-and-routing.md), [policies](../http/13-policies.md), [route middlewares](../http/14-route-middlewares.md).
- [Error handling](../http/11-error-handling.md).
- [Request storage and tracing](../http/19-request-storage-and-tracing.md).
- [`@spinajs/scheduler`](../scheduler/README.md) and [`@spinajs/queue`](../queue/README.md).
- [Migrating from Express](from-express.md).
